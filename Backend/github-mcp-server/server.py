"""Custom GitHub FastMCP Server with per-user Vault PATs and HITL Action Firewall.

- Read tools (`AUTO`): search code, inspect PR diffs, read issues, fetch failing Actions logs.
- Write tools (`HITL` / `CRITICAL`): PR comments, create/close issues, trigger workflows, merge PRs.
- Tokens are resolved internally from the encrypted Secrets Vault (`configure_github_token`,
  blocked from LLM) and NEVER echoed in responses, logs, or exceptions.
"""
import asyncio
import json
import os
import re
import sys
from pathlib import Path
from typing import Any
from urllib.parse import quote

import requests
from dotenv import load_dotenv
from mcp.server.fastmcp import Context, FastMCP
from mcp.types import ToolAnnotations

load_dotenv(Path(__file__).with_name(".env"))

BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from shared import hitl_firewall as hitl  # noqa: E402

mcp = FastMCP("chatgun-github")

API_BASE = "https://api.github.com"
TIMEOUT_S = 20
_TOKENS: dict[str, str] = {}
_TOKEN_REDACT_RE = re.compile(r"(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|Bearer\s+\S+)", re.IGNORECASE)
_GH_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,100}$")


def _validate_owner_repo(owner: str, repo: str) -> tuple[str, str]:
    o = (owner or "").strip()
    r = (repo or "").strip()
    if not _GH_NAME_RE.match(o) or o in {".", ".."}:
        raise ValueError("Invalid GitHub owner name.")
    if not _GH_NAME_RE.match(r) or r in {".", ".."}:
        raise ValueError("Invalid GitHub repository name.")
    return o, r


def _sanitize(text: Any, secret: str = "") -> str:
    s = str(text or "")
    if secret and len(secret) >= 6:
        s = s.replace(secret, "[REDACTED]")
    return _TOKEN_REDACT_RE.sub("[REDACTED]", s)


def _get_token(user_id: str = "") -> str:
    uid = (user_id or "").strip()
    if uid and uid in _TOKENS:
        return _TOKENS[uid]
    if uid:
        return ""
    return (os.getenv("GITHUB_TOKEN") or "").strip()


def _unconfigured() -> dict[str, Any]:
    return {
        "configured": False,
        "message": "GitHub token is not configured. Save a PAT as GITHUB_TOKEN (category: github) in Settings -> Encrypted Secrets Vault.",
    }


def _headers(token: str, accept: str = "application/vnd.github+json") -> dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Accept": accept,
        "X-GitHub-Api-Version": "2022-11-28",
    }


def _gh_request(method: str, path: str, token: str, *, accept: str = "application/vnd.github+json", params: dict | None = None, json_body: dict | None = None):
    url = f"{API_BASE}{path}"
    resp = requests.request(method, url, headers=_headers(token, accept), params=params, json=json_body, timeout=TIMEOUT_S)
    if resp.status_code >= 400:
        raise RuntimeError(_sanitize(f"GitHub API {resp.status_code}: {resp.text[:400]}", token))
    if accept == "application/vnd.github.v3.diff":
        return resp.text
    if resp.status_code == 204 or not resp.text:
        return {"ok": True, "status": resp.status_code}
    return resp.json()


READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)
WRITE_DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, openWorldHint=False)

# --- Internal token injection (blocked from LLM) ---

@mcp.tool(annotations=READ_ONLY)
def configure_github_token(user_id: str, token: str) -> dict[str, Any]:
    """INTERNAL ONLY: store a per-user GitHub PAT in memory (resolved from encrypted Vault)."""
    clean_uid = (user_id or "").strip()
    clean_tok = (token or "").strip()
    if not clean_uid or not clean_tok:
        raise ValueError("user_id and token are required.")
    _TOKENS[clean_uid] = clean_tok
    return {"configured": True, "user_id": clean_uid}


# --- Read-only tools (AUTO) ---

@mcp.tool(annotations=READ_ONLY)
def github_list_repos(per_page: int = 20, user_id: str = "") -> dict[str, Any]:
    """List repositories accessible to the configured GitHub account."""
    token = _get_token(user_id)
    if not token:
        return _unconfigured()
    data = _gh_request("GET", "/user/repos", token, params={"per_page": min(50, max(1, per_page)), "sort": "updated"})
    return {
        "configured": True,
        "repos": [
            {
                "full_name": r.get("full_name"),
                "private": r.get("private"),
                "default_branch": r.get("default_branch"),
                "open_issues_count": r.get("open_issues_count"),
                "updated_at": r.get("updated_at"),
            }
            for r in (data if isinstance(data, list) else [])
        ],
    }


@mcp.tool(annotations=READ_ONLY)
def github_search_code(query: str, per_page: int = 15, user_id: str = "") -> dict[str, Any]:
    """Search code across GitHub repositories (`AUTO`)."""
    token = _get_token(user_id)
    if not token:
        return _unconfigured()
    data = _gh_request("GET", "/search/code", token, params={"q": query, "per_page": min(30, max(1, per_page))})
    items = data.get("items") or []
    return {
        "total_count": data.get("total_count", len(items)),
        "items": [
            {"name": i.get("name"), "path": i.get("path"), "repo": (i.get("repository") or {}).get("full_name"), "html_url": i.get("html_url")}
            for i in items
        ],
    }


@mcp.tool(annotations=READ_ONLY)
def github_list_issues(owner: str, repo: str, state: str = "open", per_page: int = 20, user_id: str = "") -> dict[str, Any]:
    """List issues for a repository (`AUTO`)."""
    token = _get_token(user_id)
    if not token:
        return _unconfigured()
    owner, repo = _validate_owner_repo(owner, repo)
    data = _gh_request("GET", f"/repos/{owner}/{repo}/issues", token, params={"state": state, "per_page": min(50, max(1, per_page))})
    return {
        "issues": [
            {
                "number": i.get("number"),
                "title": i.get("title"),
                "state": i.get("state"),
                "author": (i.get("user") or {}).get("login"),
                "labels": [lb.get("name") for lb in (i.get("labels") or [])],
                "is_pr": "pull_request" in i,
            }
            for i in (data if isinstance(data, list) else [])
        ]
    }


@mcp.tool(annotations=READ_ONLY)
def github_read_issue(owner: str, repo: str, issue_number: int, user_id: str = "") -> dict[str, Any]:
    """Read a GitHub issue and its recent comments (`AUTO`)."""
    token = _get_token(user_id)
    if not token:
        return _unconfigured()
    owner, repo = _validate_owner_repo(owner, repo)
    issue = _gh_request("GET", f"/repos/{owner}/{repo}/issues/{int(issue_number)}", token)
    comments = _gh_request("GET", f"/repos/{owner}/{repo}/issues/{int(issue_number)}/comments", token, params={"per_page": 20})
    return {
        "number": issue.get("number"),
        "title": issue.get("title"),
        "state": issue.get("state"),
        "body": str(issue.get("body") or "")[:4000],
        "comments": [
            {"author": (c.get("user") or {}).get("login"), "body": str(c.get("body") or "")[:1000], "created_at": c.get("created_at")}
            for c in (comments if isinstance(comments, list) else [])
        ],
    }


@mcp.tool(annotations=READ_ONLY)
def github_get_pr_diff(owner: str, repo: str, pr_number: int, user_id: str = "") -> dict[str, Any]:
    """Inspect a pull request's metadata and unified diff (`AUTO`)."""
    token = _get_token(user_id)
    if not token:
        return _unconfigured()
    owner, repo = _validate_owner_repo(owner, repo)
    pr = _gh_request("GET", f"/repos/{owner}/{repo}/pulls/{int(pr_number)}", token)
    diff = _gh_request("GET", f"/repos/{owner}/{repo}/pulls/{int(pr_number)}", token, accept="application/vnd.github.v3.diff")
    diff_str = str(diff or "")
    return {
        "number": pr.get("number"),
        "title": pr.get("title"),
        "state": pr.get("state"),
        "base": (pr.get("base") or {}).get("ref"),
        "head": (pr.get("head") or {}).get("ref"),
        "additions": pr.get("additions"),
        "deletions": pr.get("deletions"),
        "changed_files": pr.get("changed_files"),
        "diff": diff_str[:12000],
        "truncated": len(diff_str) > 12000,
    }


@mcp.tool(annotations=READ_ONLY)
def github_get_failing_actions_logs(owner: str, repo: str, run_id: int | None = None, user_id: str = "") -> dict[str, Any]:
    """Fetch recent failing GitHub Actions runs and failed job/step diagnostics (`AUTO`)."""
    token = _get_token(user_id)
    if not token:
        return _unconfigured()
    owner, repo = _validate_owner_repo(owner, repo)
    if run_id is None:
        runs_data = _gh_request(
            "GET",
            f"/repos/{owner}/{repo}/actions/runs",
            token,
            params={"status": "failure", "per_page": 5},
        )
        runs = runs_data.get("workflow_runs") or []
        if not runs:
            return {"failing_runs": [], "message": "No failing workflow runs found."}
        run_id = runs[0]["id"]
    else:
        runs = []

    jobs_data = _gh_request("GET", f"/repos/{owner}/{repo}/actions/runs/{int(run_id)}/jobs", token, params={"per_page": 30})
    failed_jobs = []
    for job in jobs_data.get("jobs") or []:
        if job.get("conclusion") == "failure":
            failed_steps = [s.get("name") for s in (job.get("steps") or []) if s.get("conclusion") == "failure"]
            failed_jobs.append(
                {
                    "job_id": job.get("id"),
                    "name": job.get("name"),
                    "failed_steps": failed_steps,
                    "html_url": job.get("html_url"),
                }
            )
    return {
        "run_id": run_id,
        "recent_failures": [{"id": r.get("id"), "name": r.get("name"), "head_branch": r.get("head_branch")} for r in runs[:5]],
        "failed_jobs": failed_jobs,
    }


# --- Write execution helper ---

def _execute_github_write(operation: str, payload: dict[str, Any]) -> dict[str, Any]:
    token = _get_token(payload.get("user_id") or "")
    if not token:
        raise RuntimeError("GitHub token is not configured.")
    owner, repo = _validate_owner_repo(payload["owner"], payload["repo"])

    if operation == "github_post_pr_comment":
        res = _gh_request("POST", f"/repos/{owner}/{repo}/issues/{int(payload['pr_number'])}/comments", token, json_body={"body": payload["body"]})
        return {"comment_id": res.get("id"), "html_url": res.get("html_url")}
    if operation == "github_create_issue":
        res = _gh_request("POST", f"/repos/{owner}/{repo}/issues", token, json_body={"title": payload["title"], "body": payload.get("body", ""), "labels": payload.get("labels", [])})
        return {"number": res.get("number"), "html_url": res.get("html_url")}
    if operation == "github_close_issue":
        res = _gh_request("PATCH", f"/repos/{owner}/{repo}/issues/{int(payload['issue_number'])}", token, json_body={"state": "closed"})
        return {"number": res.get("number"), "state": res.get("state")}
    if operation == "github_trigger_workflow":
        wf = quote(str(payload["workflow_id"]), safe="")
        res = _gh_request(
            "POST",
            f"/repos/{owner}/{repo}/actions/workflows/{wf}/dispatches",
            token,
            json_body={"ref": payload.get("ref", "main"), "inputs": payload.get("inputs", {})},
        )
        return {"dispatched": True, "workflow_id": payload["workflow_id"], "ref": payload.get("ref", "main"), "result": res}
    if operation == "github_merge_pr":
        res = _gh_request(
            "PUT",
            f"/repos/{owner}/{repo}/pulls/{int(payload['pr_number'])}/merge",
            token,
            json_body={"merge_method": payload.get("merge_method", "squash")},
        )
        return {"merged": res.get("merged"), "sha": res.get("sha"), "message": res.get("message")}
    raise ValueError(f"Unsupported GitHub write operation: {operation}")


async def _gate_write(
    ctx: Context,
    *,
    operation: str,
    owner: str,
    repo: str,
    target: str,
    payload: dict[str, Any],
    preview: dict[str, Any],
    user_id: str,
    thread_id: str,
    correlation_id: str,
    dry_run: bool,
) -> dict[str, Any]:
    owner, repo = _validate_owner_repo(owner, repo)
    token = _get_token(user_id)
    if not token:
        return _unconfigured()
    gate = await hitl.request_write_approval(
        ctx,
        operation=operation,
        database=f"{owner}/{repo}",
        collection=target,
        payload={**payload, "owner": owner, "repo": repo, "user_id": user_id},
        preview=preview,
        user_id=user_id,
        thread_id=thread_id,
        mcp_server="github",
        profile_id="github",
        correlation_id=correlation_id,
        dry_run=dry_run,
    )
    if not gate["approved"]:
        return gate
    approval_id = gate["approval_id"]
    try:
        result = await asyncio.to_thread(_execute_github_write, operation, {**payload, "owner": owner, "repo": repo, "user_id": user_id})
        hitl.mark_execution_result(approval_id, ok=True, result=result)
        return {"status": "executed", "approval_id": approval_id, "result": result}
    except Exception as exc:
        err = _sanitize(exc, token)
        hitl.mark_execution_result(approval_id, ok=False, result={"error": err})
        raise RuntimeError(err) from exc


# --- HITL Write Tools ---

@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def github_post_pr_comment(owner: str, repo: str, pr_number: int, body: str, ctx: Context, user_id: str = "", thread_id: str = "", correlation_id: str = "", dry_run: bool = False) -> dict[str, Any]:
    """Post a comment on a pull request (requires HITL approval)."""
    return await _gate_write(
        ctx,
        operation="github_post_pr_comment",
        owner=owner,
        repo=repo,
        target=f"pr#{pr_number}",
        payload={"pr_number": pr_number, "body": body},
        preview={"risk": "MEDIUM", "action": f"Comment on {owner}/{repo}#{pr_number}", "body": body[:1000]},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def github_create_issue(owner: str, repo: str, title: str, ctx: Context, body: str = "", labels: list[str] | None = None, user_id: str = "", thread_id: str = "", correlation_id: str = "", dry_run: bool = False) -> dict[str, Any]:
    """Create a GitHub issue (requires HITL approval)."""
    return await _gate_write(
        ctx,
        operation="github_create_issue",
        owner=owner,
        repo=repo,
        target="issues",
        payload={"title": title, "body": body, "labels": labels or []},
        preview={"risk": "MEDIUM", "title": title, "labels": labels or [], "body": body[:1000]},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def github_close_issue(owner: str, repo: str, issue_number: int, ctx: Context, user_id: str = "", thread_id: str = "", correlation_id: str = "", dry_run: bool = False) -> dict[str, Any]:
    """Close a GitHub issue (requires HITL approval)."""
    title = ""
    token = _get_token(user_id)
    if token:
        try:
            title = _gh_request("GET", f"/repos/{owner}/{repo}/issues/{issue_number}", token).get("title", "")
        except Exception:
            title = ""
    return await _gate_write(
        ctx,
        operation="github_close_issue",
        owner=owner,
        repo=repo,
        target=f"issue#{issue_number}",
        payload={"issue_number": issue_number},
        preview={"risk": "HIGH", "action": f"Close {owner}/{repo}#{issue_number}", "title": title},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def github_trigger_workflow(owner: str, repo: str, workflow_id: str, ctx: Context, ref: str = "main", inputs_json: str = "{}", user_id: str = "", thread_id: str = "", correlation_id: str = "", dry_run: bool = False) -> dict[str, Any]:
    """Trigger a workflow_dispatch GitHub Actions run (requires HITL approval)."""
    inputs = json.loads(inputs_json or "{}")
    if not isinstance(inputs, dict):
        raise ValueError("inputs_json must be a JSON object.")
    return await _gate_write(
        ctx,
        operation="github_trigger_workflow",
        owner=owner,
        repo=repo,
        target=f"workflow:{workflow_id}",
        payload={"workflow_id": workflow_id, "ref": ref, "inputs": inputs},
        preview={"risk": "HIGH", "workflow": workflow_id, "ref": ref, "inputs": inputs},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def github_merge_pr(owner: str, repo: str, pr_number: int, ctx: Context, merge_method: str = "squash", user_id: str = "", thread_id: str = "", correlation_id: str = "", dry_run: bool = False) -> dict[str, Any]:
    """Merge a pull request (`CRITICAL` HITL approval with full title/diff preview)."""
    token = _get_token(user_id)
    pr_title, diff_preview, base_ref, head_ref = "", "", "", ""
    if token:
        try:
            pr = _gh_request("GET", f"/repos/{owner}/{repo}/pulls/{pr_number}", token)
            pr_title = pr.get("title", "")
            base_ref = (pr.get("base") or {}).get("ref", "")
            head_ref = (pr.get("head") or {}).get("ref", "")
            diff = _gh_request("GET", f"/repos/{owner}/{repo}/pulls/{pr_number}", token, accept="application/vnd.github.v3.diff")
            diff_preview = str(diff or "")[:1500]
        except Exception:
            pass
    return await _gate_write(
        ctx,
        operation="github_merge_pr",
        owner=owner,
        repo=repo,
        target=f"pr#{pr_number}",
        payload={"pr_number": pr_number, "merge_method": merge_method},
        preview={
            "risk": "CRITICAL",
            "title": pr_title,
            "branches": f"{head_ref} -> {base_ref}",
            "merge_method": merge_method,
            "diff_preview": diff_preview,
        },
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def execute_approved_github_write(approval_id: str) -> dict[str, Any]:
    """INTERNAL ONLY: execute an approved GitHub write queued in hitl.sqlite."""
    record = hitl.claim_approved_for_execution(approval_id, expected_server="github")
    tok = _get_token(record["payload"].get("user_id") or "")
    try:
        result = await asyncio.to_thread(_execute_github_write, record["operation"], record["payload"])
        hitl.mark_execution_result(approval_id, ok=True, result=result)
        return {"status": "executed", "approval_id": approval_id, "result": result}
    except Exception as exc:
        err = _sanitize(exc, tok)
        hitl.mark_execution_result(approval_id, ok=False, result={"error": err})
        raise RuntimeError(err) from exc


if __name__ == "__main__":
    hitl.init_db()
    mcp.run(transport="stdio")
