"""Scoped Filesystem + Git FastMCP Server gated by path jail, secret denylist, and HITL firewall."""
import asyncio
import fnmatch
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from mcp.server.fastmcp import Context, FastMCP
from mcp.types import ToolAnnotations

load_dotenv(Path(__file__).with_name(".env"))

BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from security import (  # noqa: E402
    ensure_in_jail,
    is_ignored,
    list_roots,
    load_gitignore_patterns,
    make_unified_diff,
    register_root,
    remove_root,
)
from shared import hitl_firewall as hitl  # noqa: E402

mcp = FastMCP("chatgun-workspace")

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)
WRITE_DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, openWorldHint=False)
_SAFE_BRANCH_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/\-]{0,120}$")
_SAFE_REMOTE_RE = re.compile(r"^[A-Za-z0-9._\-]{1,64}$")


def _run_git(root: Path, args: list[str], timeout: int = 20) -> str:
    proc = subprocess.run(
        ["git", *args],
        cwd=str(root),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )
    if proc.returncode != 0:
        raise RuntimeError((proc.stderr or proc.stdout or f"git exited {proc.returncode}").strip()[:1000])
    return proc.stdout


# --- Internal workspace root management (blocked from LLM) ---

@mcp.tool(annotations=READ_ONLY)
def register_workspace_root(path: str, label: str = "") -> dict[str, Any]:
    """INTERNAL ONLY: explicitly register an allowed workspace root directory."""
    return {"registered": True, "root": register_root(path, label=label)}


@mcp.tool(annotations=READ_ONLY)
def remove_workspace_root(path: str) -> dict[str, Any]:
    """INTERNAL ONLY: unregister an allowed workspace root directory."""
    return {"removed": remove_root(path)}


# --- Read-only tools (AUTO) ---

@mcp.tool(annotations=READ_ONLY)
def list_workspace_roots() -> dict[str, Any]:
    """List explicitly allowed workspace root directories."""
    return {"roots": list_roots()}


@mcp.tool(annotations=READ_ONLY)
def workspace_tree(root_path: str, max_depth: int = 3, max_entries: int = 150) -> dict[str, Any]:
    """Show directory tree inside an allowed workspace root (honors .gitignore & secret denylist)."""
    target, root = ensure_in_jail(root_path, allow_secret=True)
    if not target.is_dir():
        raise ValueError("root_path must be a directory.")
    patterns = load_gitignore_patterns(root)
    entries: list[str] = []
    max_d = max(1, min(int(max_depth or 3), 6))
    cap = max(10, min(int(max_entries or 150), 400))

    def walk(cur: Path, depth: int) -> None:
        if depth > max_d or len(entries) >= cap:
            return
        try:
            children = sorted(cur.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
        except OSError:
            return
        for child in children:
            if len(entries) >= cap:
                return
            if is_ignored(child, root, patterns):
                continue
            try:
                resolved_child, child_root = ensure_in_jail(str(child), allow_secret=False)
                if child_root != root:
                    continue
            except ValueError:
                continue
            rel = child.relative_to(target).as_posix()
            entries.append(f"{rel}/" if child.is_dir() else rel)
            if child.is_dir():
                walk(resolved_child, depth + 1)

    walk(target, 1)
    return {"root": str(root), "entries": entries, "truncated": len(entries) >= cap}


@mcp.tool(annotations=READ_ONLY)
def workspace_search(root_path: str, query: str, glob_pattern: str = "*", max_results: int = 50) -> dict[str, Any]:
    """Search text across files inside an allowed workspace root (honors .gitignore & secret denylist)."""
    target, root = ensure_in_jail(root_path, allow_secret=True)
    if not target.is_dir():
        raise ValueError("root_path must be a directory.")
    needle = str(query or "").lower()
    if not needle:
        raise ValueError("query is required.")
    patterns = load_gitignore_patterns(root)
    cap = max(1, min(int(max_results or 50), 150))
    matches: list[dict[str, Any]] = []

    for fp in target.rglob("*"):
        if len(matches) >= cap:
            break
        if not fp.is_file() or is_ignored(fp, root, patterns):
            continue
        try:
            resolved_fp, fp_root = ensure_in_jail(str(fp), allow_secret=False)
            if fp_root != root:
                continue
        except ValueError:
            continue
        if glob_pattern and glob_pattern != "*" and not fnmatch.fnmatch(resolved_fp.name, glob_pattern):
            continue
        try:
            raw = resolved_fp.read_bytes()
            if b"\x00" in raw[:2048] or len(raw) > 2_000_000:
                continue
            for lineno, line in enumerate(raw.decode("utf-8", errors="ignore").splitlines(), 1):
                if needle in line.lower():
                    matches.append({"file": fp.relative_to(root).as_posix(), "line": lineno, "text": line[:200]})
                    if len(matches) >= cap:
                        break
        except OSError:
            continue
    return {"root": str(root), "query": query, "matches": matches, "truncated": len(matches) >= cap}


@mcp.tool(annotations=READ_ONLY)
def workspace_read_file(file_path: str, start_line: int = 1, end_line: int = 250) -> dict[str, Any]:
    """Read lines of a text file inside an allowed workspace root (secret files blocked)."""
    target, root = ensure_in_jail(file_path)
    if not target.is_file():
        raise ValueError(f"File not found: {target.name}")
    raw = target.read_bytes()
    if b"\x00" in raw[:2048]:
        raise ValueError("Binary file cannot be read as text.")
    lines = raw.decode("utf-8", errors="replace").splitlines()
    s = max(1, int(start_line or 1))
    e = min(len(lines), max(s, int(end_line or (s + 249))))
    snippet = "\n".join(f"{i}: {lines[i - 1]}" for i in range(s, e + 1))
    return {"file": target.relative_to(root).as_posix(), "start_line": s, "end_line": e, "total_lines": len(lines), "content": snippet[:12000]}


@mcp.tool(annotations=READ_ONLY)
def git_status(root_path: str) -> dict[str, Any]:
    """Return `git status --short --branch` for an allowed workspace root."""
    _, root = ensure_in_jail(root_path, allow_secret=True)
    return {"root": str(root), "status": _run_git(root, ["status", "--short", "--branch"]).strip()}


@mcp.tool(annotations=READ_ONLY)
def git_diff(root_path: str, staged: bool = False, path: str = "") -> dict[str, Any]:
    """Return `git diff` (optionally staged or scoped to one file)."""
    _, root = ensure_in_jail(root_path, allow_secret=True)
    args = ["diff"]
    if staged:
        args.append("--staged")
    if path:
        target, _ = ensure_in_jail(str(root / path))
        if not target.is_relative_to(root):
            raise ValueError("git_diff path must belong to the specified root_path.")
        args.extend(["--", target.relative_to(root).as_posix()])
    diff = _run_git(root, args)
    return {"root": str(root), "staged": staged, "diff": diff[:12000], "truncated": len(diff) > 12000}


@mcp.tool(annotations=READ_ONLY)
def git_log(root_path: str, limit: int = 15) -> dict[str, Any]:
    """Return recent git commits (`git log --oneline`)."""
    _, root = ensure_in_jail(root_path, allow_secret=True)
    n = max(1, min(int(limit or 15), 50))
    return {"root": str(root), "log": _run_git(root, ["log", f"-n{n}", "--oneline"]).strip()}


# --- Execution helper ---

def _execute_workspace_write(operation: str, payload: dict[str, Any]) -> dict[str, Any]:
    if operation == "workspace_write_file":
        target, root = ensure_in_jail(payload["file_path"])
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(payload["content"], encoding="utf-8")
        return {"written": True, "file": target.relative_to(root).as_posix(), "bytes": len(payload["content"].encode("utf-8"))}

    if operation == "workspace_patch_file":
        target, root = ensure_in_jail(payload["file_path"])
        old = target.read_text(encoding="utf-8")
        if payload["target"] not in old:
            raise ValueError("Patch target text not found in file.")
        updated = old.replace(payload["target"], payload["replacement"], 1)
        target.write_text(updated, encoding="utf-8")
        return {"patched": True, "file": target.relative_to(root).as_posix()}

    if operation == "git_commit":
        _, root = ensure_in_jail(payload["root_path"], allow_secret=True)
        files = payload.get("files") or []
        if not files:
            raise ValueError("git_commit requires an explicit non-empty list of files (directories and `git add -u` are blocked).")
        safe_rels = []
        for f in files:
            target, _ = ensure_in_jail(str(root / f))
            if not target.is_relative_to(root):
                raise ValueError(f"File '{f}' does not belong to root '{root}'.")
            if target.is_dir():
                raise ValueError(f"Directory staging is blocked in git_commit: '{f}'. List explicit files.")
            safe_rels.append(target.relative_to(root).as_posix())
        _run_git(root, ["add", "--", *safe_rels])
        out = _run_git(root, ["commit", "-m", payload["message"]])
        return {"committed": True, "files": safe_rels, "output": out.strip()[:1000]}

    if operation == "git_branch":
        _, root = ensure_in_jail(payload["root_path"], allow_secret=True)
        branch = payload["branch_name"]
        args = ["checkout", "-b", branch] if payload.get("checkout", True) else ["branch", branch]
        out = _run_git(root, args)
        return {"branch": branch, "output": out.strip()[:500]}

    if operation == "git_push":
        _, root = ensure_in_jail(payload["root_path"], allow_secret=True)
        args = ["push", payload.get("remote", "origin")]
        if payload.get("branch"):
            args.append(payload["branch"])
        out = _run_git(root, args, timeout=60)
        return {"pushed": True, "output": out.strip()[:1000]}

    raise ValueError(f"Unsupported workspace write operation: {operation}")


async def _gate_write(ctx: Context, *, operation: str, target_label: str, root_label: str, payload: dict[str, Any], preview: dict[str, Any], user_id: str, thread_id: str, correlation_id: str, dry_run: bool) -> dict[str, Any]:
    gate = await hitl.request_write_approval(
        ctx,
        operation=operation,
        database=root_label,
        collection=target_label,
        payload=payload,
        preview=preview,
        user_id=user_id,
        thread_id=thread_id,
        mcp_server="workspace",
        profile_id="workspace",
        correlation_id=correlation_id,
        dry_run=dry_run,
    )
    if not gate["approved"]:
        return gate
    approval_id = gate["approval_id"]
    try:
        result = await asyncio.to_thread(_execute_workspace_write, operation, payload)
        hitl.mark_execution_result(approval_id, ok=True, result=result)
        return {"status": "executed", "approval_id": approval_id, "result": result}
    except Exception as exc:
        hitl.mark_execution_result(approval_id, ok=False, result={"error": str(exc)})
        raise


# --- Write tools (HITL / CRITICAL with unified diff previews) ---

@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def workspace_write_file(file_path: str, content: str, ctx: Context, user_id: str = "", thread_id: str = "", correlation_id: str = "", dry_run: bool = False) -> dict[str, Any]:
    """Write or overwrite a file inside an allowed workspace root (`HITL` with unified diff preview)."""
    target, root = ensure_in_jail(file_path)
    old_text = target.read_text(encoding="utf-8", errors="replace") if target.exists() else ""
    rel = target.relative_to(root).as_posix()
    diff = make_unified_diff(old_text, content, rel)
    return await _gate_write(
        ctx,
        operation="workspace_write_file",
        target_label=rel,
        root_label=root.name,
        payload={"file_path": str(target), "content": content},
        preview={"risk": "HIGH", "file": rel, "diff": diff},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def workspace_patch_file(file_path: str, target: str, replacement: str, ctx: Context, user_id: str = "", thread_id: str = "", correlation_id: str = "", dry_run: bool = False) -> dict[str, Any]:
    """Patch one exact snippet inside an allowed workspace file (`HITL` with unified diff preview)."""
    resolved, root = ensure_in_jail(file_path)
    if not resolved.is_file():
        raise ValueError(f"File not found: {resolved.name}")
    old_text = resolved.read_text(encoding="utf-8")
    if target not in old_text:
        raise ValueError("Target snippet not found in file.")
    new_text = old_text.replace(target, replacement, 1)
    rel = resolved.relative_to(root).as_posix()
    diff = make_unified_diff(old_text, new_text, rel)
    return await _gate_write(
        ctx,
        operation="workspace_patch_file",
        target_label=rel,
        root_label=root.name,
        payload={"file_path": str(resolved), "target": target, "replacement": replacement},
        preview={"risk": "HIGH", "file": rel, "diff": diff},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def git_commit(root_path: str, message: str, ctx: Context, files: list[str] | None = None, user_id: str = "", thread_id: str = "", correlation_id: str = "", dry_run: bool = False) -> dict[str, Any]:
    """Commit explicitly listed files in an allowed workspace repo (`HITL` with status/diff preview)."""
    _, root = ensure_in_jail(root_path, allow_secret=True)
    if not files:
        raise ValueError("files must explicitly list the files to commit (implicit staging is blocked).")
    safe_files = []
    for f in files:
        target, _ = ensure_in_jail(str(root / f))
        if not target.is_relative_to(root):
            raise ValueError(f"File '{f}' does not belong to root '{root}'.")
        if target.is_dir():
            raise ValueError(f"Directory staging is blocked in git_commit: '{f}'. List explicit files.")
        safe_files.append(target.relative_to(root).as_posix())
    status = _run_git(root, ["status", "--short", "--", *safe_files])
    diff = _run_git(root, ["diff", "--stat", "--", *safe_files])
    staged_diff = _run_git(root, ["diff", "--staged", "--stat"])
    return await _gate_write(
        ctx,
        operation="git_commit",
        target_label="commit",
        root_label=root.name,
        payload={"root_path": str(root), "message": message, "files": safe_files},
        preview={"risk": "HIGH", "message": message, "files": safe_files, "status": status.strip(), "diff_stat": diff.strip()[:1000], "staged_diff_stat": staged_diff.strip()[:500]},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def git_branch(root_path: str, branch_name: str, ctx: Context, checkout: bool = True, user_id: str = "", thread_id: str = "", correlation_id: str = "", dry_run: bool = False) -> dict[str, Any]:
    """Create (and optionally checkout) a git branch (`HITL`)."""
    _, root = ensure_in_jail(root_path, allow_secret=True)
    if not _SAFE_BRANCH_RE.match(str(branch_name or "")):
        raise ValueError("Invalid branch name.")
    return await _gate_write(
        ctx,
        operation="git_branch",
        target_label=branch_name,
        root_label=root.name,
        payload={"root_path": str(root), "branch_name": branch_name, "checkout": checkout},
        preview={"risk": "MEDIUM", "branch": branch_name, "checkout": checkout},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def git_push(root_path: str, ctx: Context, remote: str = "origin", branch: str = "", user_id: str = "", thread_id: str = "", correlation_id: str = "", dry_run: bool = False) -> dict[str, Any]:
    """Push commits to remote (`CRITICAL` HITL approval)."""
    _, root = ensure_in_jail(root_path, allow_secret=True)
    if not _SAFE_REMOTE_RE.match(str(remote or "")):
        raise ValueError("Invalid git remote name.")
    if branch and not _SAFE_BRANCH_RE.match(branch):
        raise ValueError("Invalid git branch name.")
    return await _gate_write(
        ctx,
        operation="git_push",
        target_label=f"{remote}/{branch or 'HEAD'}",
        root_label=root.name,
        payload={"root_path": str(root), "remote": remote, "branch": branch},
        preview={"risk": "CRITICAL", "remote": remote, "branch": branch or "(current)"},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def execute_approved_workspace_write(approval_id: str) -> dict[str, Any]:
    """INTERNAL ONLY: execute an approved workspace write queued in hitl.sqlite."""
    record = hitl.claim_approved_for_execution(approval_id, expected_server="workspace")
    try:
        result = await asyncio.to_thread(_execute_workspace_write, record["operation"], record["payload"])
        hitl.mark_execution_result(approval_id, ok=True, result=result)
        return {"status": "executed", "approval_id": approval_id, "result": result}
    except Exception as exc:
        hitl.mark_execution_result(approval_id, ok=False, result={"error": str(exc)})
        raise


if __name__ == "__main__":
    hitl.init_db()
    mcp.run(transport="stdio")
