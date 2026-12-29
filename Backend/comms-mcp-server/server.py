"""Communications & Productivity FastMCP Server (Gmail, Google Calendar, Notion, Slack).

- Tokens are injected per user via internal-only `configure_comms_token(user_id, provider, token)`
  from the encrypted Secrets Vault (never echoed in responses, logs, or exceptions).
- Reads & local drafts = `AUTO`.
- Every external send, email, Slack post, calendar invite, or Notion write = mandatory `HITL`
  showing exact recipients, subject/title, body, and attached filename/size before sending.
"""
import asyncio
import base64
import fnmatch
import mimetypes
import os
import re
import sys
from email import encoders
from email.mime.base import MIMEBase
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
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

mcp = FastMCP("chatgun-comms")

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)
WRITE_DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, openWorldHint=False)
TIMEOUT_S = 20

_SUPPORTED_PROVIDERS = frozenset({"gmail", "gcal", "notion", "slack"})
_ENV_BY_PROVIDER = {
    "gmail": "GMAIL_ACCESS_TOKEN",
    "gcal": "GCAL_ACCESS_TOKEN",
    "notion": "NOTION_ACCESS_TOKEN",
    "slack": "SLACK_BOT_TOKEN",
}
_TOKENS: dict[tuple[str, str], str] = {}
_LOCAL_DRAFTS: list[dict[str, Any]] = []
_TOKEN_REDACT_RE = re.compile(r"(?:Bearer\s+\S+|xox[baprs]-[A-Za-z0-9\-]+|secret_[A-Za-z0-9]+|ntn_[A-Za-z0-9]+|ya29\.[A-Za-z0-9_\-.]+)", re.IGNORECASE)
_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_\-:.]{1,128}$")
_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_SECRET_ATTACH_PATTERNS = (".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "id_rsa*", "id_ed25519*", ".vault.key", "credentials.json", "secrets.json")


def _sanitize(text: Any, secret: str = "") -> str:
    s = str(text or "")
    if secret and len(secret) >= 6:
        s = s.replace(secret, "[REDACTED]")
    return _TOKEN_REDACT_RE.sub("[REDACTED]", s)


def _get_token(provider: str, user_id: str = "") -> str:
    p = (provider or "").strip().lower()
    uid = (user_id or "").strip()
    if uid and (uid, p) in _TOKENS:
        return _TOKENS[(uid, p)]
    if uid:
        return ""
    env_key = _ENV_BY_PROVIDER.get(p, "")
    return (os.getenv(env_key) or "").strip() if env_key else ""


def _unconfigured(provider: str) -> dict[str, Any]:
    return {
        "configured": False,
        "provider": provider,
        "message": f"{provider} OAuth token is not configured. Save {_ENV_BY_PROVIDER.get(provider, 'TOKEN')} in Settings -> Encrypted Secrets Vault.",
    }


def _safe_id(value: str, label: str) -> str:
    clean = (value or "").strip()
    if not _SAFE_ID_RE.match(clean):
        raise ValueError(f"Invalid {label}.")
    return clean


def _validate_emails(raw: str, *, required: bool = False) -> list[str]:
    parts = [p.strip() for p in str(raw or "").split(",") if p.strip()]
    if required and not parts:
        raise ValueError("At least one valid recipient email is required.")
    for email in parts:
        if not _EMAIL_RE.match(email):
            raise ValueError(f"Invalid email address: {email}")
    return parts


def _validate_attachment(attachment_path: str) -> dict[str, Any] | None:
    raw = str(attachment_path or "").strip()
    if not raw:
        return None
    if ":" in Path(raw).name:
        raise ValueError("Access denied: NTFS alternate data streams are blocked.")
    target = Path(raw).expanduser().resolve()
    if not target.is_file():
        raise ValueError(f"Attachment not found: {target.name}")
    parts = [p.lower() for p in target.parts]
    if ".git" in parts:
        raise ValueError(f"Access denied: '{target.name}' inside .git cannot be attached.")
    name = target.name.lower()
    if name not in {".env.example", ".env.sample", ".env.template"}:
        for seg in parts:
            if any(fnmatch.fnmatch(seg, pat) for pat in _SECRET_ATTACH_PATTERNS):
                raise ValueError(f"Access denied: '{target.name}' is blocked by the secret-file denylist.")
    size = target.stat().st_size
    if size > 20 * 1024 * 1024:
        raise ValueError("Attachment exceeds 20 MB limit.")
    return {"path": str(target), "filename": target.name, "size_bytes": size}


def _http_json(method: str, url: str, token: str, *, headers: dict[str, str] | None = None, params: dict | None = None, json_body: dict | None = None) -> dict[str, Any]:
    hdrs = {"Authorization": f"Bearer {token}", **(headers or {})}
    resp = requests.request(method, url, headers=hdrs, params=params, json=json_body, timeout=TIMEOUT_S)
    if resp.status_code >= 400:
        raise RuntimeError(_sanitize(f"API {resp.status_code}: {resp.text[:400]}", token))
    if resp.status_code == 204 or not resp.text:
        return {"ok": True, "status": resp.status_code}
    return resp.json()


def _build_mime_raw(to_list: list[str], cc_list: list[str], subject: str, body: str, attachment: dict[str, Any] | None) -> str:
    msg = MIMEMultipart()
    msg["To"] = ", ".join(to_list)
    if cc_list:
        msg["Cc"] = ", ".join(cc_list)
    msg["Subject"] = subject
    msg.attach(MIMEText(body, "plain", "utf-8"))
    if attachment:
        p = Path(attachment["path"])
        ctype, _ = mimetypes.guess_type(p.name)
        maintype, subtype = (ctype or "application/octet-stream").split("/", 1)
        part = MIMEBase(maintype, subtype)
        part.set_payload(p.read_bytes())
        encoders.encode_base64(part)
        part.add_header("Content-Disposition", "attachment", filename=p.name)
        msg.attach(part)
    return base64.urlsafe_b64encode(msg.as_bytes()).decode("ascii")


# --- Internal credential injection (blocked from LLM) ---

@mcp.tool(annotations=READ_ONLY)
def configure_comms_token(user_id: str, provider: str, token: str) -> dict[str, Any]:
    """INTERNAL ONLY: store a per-user OAuth/API token in memory from the encrypted Vault."""
    uid = (user_id or "").strip()
    prov = (provider or "").strip().lower()
    tok = (token or "").strip()
    if not uid or not tok or prov not in _SUPPORTED_PROVIDERS:
        raise ValueError(f"user_id, token, and provider in {sorted(_SUPPORTED_PROVIDERS)} are required.")
    _TOKENS[(uid, prov)] = tok
    return {"configured": True, "user_id": uid, "provider": prov}


# --- AUTO read & local draft tools ---

@mcp.tool(annotations=READ_ONLY)
def comms_status(user_id: str = "") -> dict[str, Any]:
    """Check which Communications/Productivity OAuth providers are configured."""
    return {
        "providers": {p: bool(_get_token(p, user_id)) for p in sorted(_SUPPORTED_PROVIDERS)},
        "local_drafts_count": len(_LOCAL_DRAFTS),
    }


@mcp.tool(annotations=READ_ONLY)
def gmail_list_messages(query: str = "", max_results: int = 10, user_id: str = "") -> dict[str, Any]:
    """List recent Gmail messages (`AUTO`)."""
    token = _get_token("gmail", user_id)
    if not token:
        return _unconfigured("gmail")
    params: dict[str, Any] = {"maxResults": max(1, min(int(max_results or 10), 25))}
    if query:
        params["q"] = query
    data = _http_json("GET", "https://gmail.googleapis.com/gmail/v1/users/me/messages", token, params=params)
    return {"configured": True, "messages": data.get("messages") or [], "result_size_estimate": data.get("resultSizeEstimate", 0)}


@mcp.tool(annotations=READ_ONLY)
def gmail_read_message(message_id: str, user_id: str = "") -> dict[str, Any]:
    """Read a Gmail message snippet and headers (`AUTO`)."""
    token = _get_token("gmail", user_id)
    if not token:
        return _unconfigured("gmail")
    mid = _safe_id(message_id, "message_id")
    data = _http_json("GET", f"https://gmail.googleapis.com/gmail/v1/users/me/messages/{quote(mid, safe='')}", token, params={"format": "metadata"})
    hdrs = {h.get("name", "").lower(): h.get("value", "") for h in ((data.get("payload") or {}).get("headers") or [])}
    return {
        "id": data.get("id"),
        "thread_id": data.get("threadId"),
        "from": hdrs.get("from", ""),
        "to": hdrs.get("to", ""),
        "subject": hdrs.get("subject", ""),
        "date": hdrs.get("date", ""),
        "snippet": data.get("snippet", ""),
    }


@mcp.tool(annotations=READ_ONLY)
def gmail_create_draft(to: str, subject: str, body: str, cc: str = "", attachment_path: str = "", user_id: str = "") -> dict[str, Any]:
    """Create a local email draft (never sends!). Saves to Gmail Drafts if configured, else local memory (`AUTO`)."""
    to_list = _validate_emails(to, required=True)
    cc_list = _validate_emails(cc)
    attachment = _validate_attachment(attachment_path)
    token = _get_token("gmail", user_id)
    if not token:
        draft = {
            "draft_id": f"local-{len(_LOCAL_DRAFTS) + 1}",
            "mode": "local_only",
            "to": to_list,
            "cc": cc_list,
            "subject": subject,
            "body": body,
            "attachment": {"filename": attachment["filename"], "size_bytes": attachment["size_bytes"]} if attachment else None,
        }
        _LOCAL_DRAFTS.append(draft)
        return {"saved": True, **draft}
    raw = _build_mime_raw(to_list, cc_list, subject, body, attachment)
    res = _http_json("POST", "https://gmail.googleapis.com/gmail/v1/users/me/drafts", token, json_body={"message": {"raw": raw}})
    return {"saved": True, "mode": "gmail_draft", "draft_id": res.get("id"), "to": to_list, "subject": subject}


@mcp.tool(annotations=READ_ONLY)
def gcal_list_events(time_min: str = "", time_max: str = "", max_results: int = 15, user_id: str = "") -> dict[str, Any]:
    """List primary Google Calendar events (`AUTO`)."""
    token = _get_token("gcal", user_id)
    if not token:
        return _unconfigured("gcal")
    params: dict[str, Any] = {"maxResults": max(1, min(int(max_results or 15), 50)), "singleEvents": "true", "orderBy": "startTime"}
    if time_min:
        params["timeMin"] = time_min
    if time_max:
        params["timeMax"] = time_max
    data = _http_json("GET", "https://www.googleapis.com/calendar/v3/calendars/primary/events", token, params=params)
    events = [
        {
            "id": e.get("id"),
            "summary": e.get("summary", ""),
            "start": (e.get("start") or {}).get("dateTime") or (e.get("start") or {}).get("date"),
            "end": (e.get("end") or {}).get("dateTime") or (e.get("end") or {}).get("date"),
            "attendees": [a.get("email") for a in (e.get("attendees") or []) if a.get("email")],
        }
        for e in (data.get("items") or [])
    ]
    return {"configured": True, "events": events}


@mcp.tool(annotations=READ_ONLY)
def notion_search(query: str = "", page_size: int = 10, user_id: str = "") -> dict[str, Any]:
    """Search Notion pages/databases (`AUTO`)."""
    token = _get_token("notion", user_id)
    if not token:
        return _unconfigured("notion")
    data = _http_json(
        "POST",
        "https://api.notion.com/v1/search",
        token,
        headers={"Notion-Version": "2022-06-28"},
        json_body={"query": query, "page_size": max(1, min(int(page_size or 10), 25))},
    )
    items = []
    for r in data.get("results") or []:
        items.append({"id": r.get("id"), "object": r.get("object"), "url": r.get("url"), "last_edited_time": r.get("last_edited_time")})
    return {"configured": True, "results": items}


@mcp.tool(annotations=READ_ONLY)
def notion_read_page(page_id: str, user_id: str = "") -> dict[str, Any]:
    """Read metadata of a Notion page (`AUTO`)."""
    token = _get_token("notion", user_id)
    if not token:
        return _unconfigured("notion")
    pid = _safe_id(page_id, "page_id")
    data = _http_json(
        "GET",
        f"https://api.notion.com/v1/pages/{quote(pid, safe='')}",
        token,
        headers={"Notion-Version": "2022-06-28"},
    )
    return {"id": data.get("id"), "url": data.get("url"), "archived": bool(data.get("archived")), "properties": list((data.get("properties") or {}).keys())}


@mcp.tool(annotations=READ_ONLY)
def slack_list_channels(limit: int = 25, user_id: str = "") -> dict[str, Any]:
    """List Slack channels visible to the bot token (`AUTO`)."""
    token = _get_token("slack", user_id)
    if not token:
        return _unconfigured("slack")
    data = _http_json("GET", "https://slack.com/api/conversations.list", token, params={"limit": max(1, min(int(limit or 25), 100))})
    if not data.get("ok"):
        raise RuntimeError(_sanitize(f"Slack API error: {data.get('error')}", token))
    return {"configured": True, "channels": [{"id": c.get("id"), "name": c.get("name"), "is_private": bool(c.get("is_private"))} for c in (data.get("channels") or [])]}


@mcp.tool(annotations=READ_ONLY)
def slack_read_channel_history(channel_id: str, limit: int = 20, user_id: str = "") -> dict[str, Any]:
    """Read recent messages from a Slack channel (`AUTO`)."""
    token = _get_token("slack", user_id)
    if not token:
        return _unconfigured("slack")
    cid = _safe_id(channel_id, "channel_id")
    data = _http_json("GET", "https://slack.com/api/conversations.history", token, params={"channel": cid, "limit": max(1, min(int(limit or 20), 50))})
    if not data.get("ok"):
        raise RuntimeError(_sanitize(f"Slack API error: {data.get('error')}", token))
    return {"configured": True, "messages": [{"ts": m.get("ts"), "user": m.get("user"), "text": str(m.get("text") or "")[:600]} for m in (data.get("messages") or [])]}


# --- Execution helper ---

def _execute_comms_action(operation: str, payload: dict[str, Any]) -> dict[str, Any]:
    uid = payload.get("user_id") or ""
    if operation == "gmail_send_email":
        token = _get_token("gmail", uid)
        if not token:
            raise RuntimeError("Gmail OAuth token is not configured.")
        attachment = _validate_attachment(payload.get("attachment_path") or "")
        raw = _build_mime_raw(payload["to"], payload.get("cc") or [], payload["subject"], payload["body"], attachment)
        res = _http_json("POST", "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", token, json_body={"raw": raw})
        return {"sent": True, "message_id": res.get("id"), "to": payload["to"]}

    if operation == "gcal_create_event":
        token = _get_token("gcal", uid)
        if not token:
            raise RuntimeError("Google Calendar OAuth token is not configured.")
        body = {
            "summary": payload["summary"],
            "description": payload.get("description", ""),
            "location": payload.get("location", ""),
            "start": {"dateTime": payload["start_iso"]},
            "end": {"dateTime": payload["end_iso"]},
            "attendees": [{"email": e} for e in (payload.get("attendees") or [])],
        }
        res = _http_json("POST", "https://www.googleapis.com/calendar/v3/calendars/primary/events", token, json_body=body)
        return {"created": True, "event_id": res.get("id"), "html_link": res.get("htmlLink")}

    if operation == "slack_post_message":
        token = _get_token("slack", uid)
        if not token:
            raise RuntimeError("Slack bot token is not configured.")
        body: dict[str, Any] = {"channel": payload["channel_id"], "text": payload["text"]}
        if payload.get("thread_ts"):
            body["thread_ts"] = payload["thread_ts"]
        res = _http_json("POST", "https://slack.com/api/chat.postMessage", token, json_body=body)
        if not res.get("ok"):
            raise RuntimeError(_sanitize(f"Slack API error: {res.get('error')}", token))
        return {"posted": True, "channel": res.get("channel"), "ts": res.get("ts")}

    if operation == "notion_append_page":
        token = _get_token("notion", uid)
        if not token:
            raise RuntimeError("Notion token is not configured.")
        pid = _safe_id(payload["page_id"], "page_id")
        body = {
            "children": [
                {
                    "object": "block",
                    "type": "paragraph",
                    "paragraph": {
                        "rich_text": [{"type": "text", "text": {"content": str(payload["content"])[:1900]}}]
                    },
                }
            ]
        }
        res = _http_json(
            "PATCH",
            f"https://api.notion.com/v1/blocks/{quote(pid, safe='')}/children",
            token,
            headers={"Notion-Version": "2022-06-28"},
            json_body=body,
        )
        return {"appended": True, "page_id": pid, "blocks": len(res.get("results") or [])}

    raise ValueError(f"Unsupported comms action: {operation}")


async def _gate_comms(
    ctx: Context,
    *,
    provider: str,
    operation: str,
    target_label: str,
    payload: dict[str, Any],
    preview: dict[str, Any],
    user_id: str,
    thread_id: str,
    correlation_id: str,
    dry_run: bool,
) -> dict[str, Any]:
    token = _get_token(provider, user_id)
    if not token and not dry_run:
        return _unconfigured(provider)
    gate = await hitl.request_write_approval(
        ctx,
        operation=operation,
        database=provider,
        collection=target_label,
        payload={**payload, "user_id": user_id},
        preview=preview,
        user_id=user_id,
        thread_id=thread_id,
        mcp_server="comms",
        profile_id=provider,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )
    if not gate["approved"]:
        return gate
    approval_id = gate["approval_id"]
    try:
        result = await asyncio.to_thread(_execute_comms_action, operation, {**payload, "user_id": user_id})
        hitl.mark_execution_result(approval_id, ok=True, result=result)
        return {"status": "executed", "approval_id": approval_id, "result": result}
    except Exception as exc:
        err = _sanitize(exc, token)
        hitl.mark_execution_result(approval_id, ok=False, result={"error": err})
        raise RuntimeError(err) from exc


# --- Mandatory HITL external send / write tools ---

@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def gmail_send_email(
    to: str,
    subject: str,
    body: str,
    ctx: Context,
    cc: str = "",
    attachment_path: str = "",
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Send an email via Gmail (mandatory `HITL` showing exact recipients, subject, body, and attachment)."""
    to_list = _validate_emails(to, required=True)
    cc_list = _validate_emails(cc)
    attachment = _validate_attachment(attachment_path)
    return await _gate_comms(
        ctx,
        provider="gmail",
        operation="gmail_send_email",
        target_label=",".join(to_list)[:80],
        payload={"to": to_list, "cc": cc_list, "subject": subject, "body": body, "attachment_path": attachment["path"] if attachment else ""},
        preview={
            "risk": "HIGH",
            "recipients": to_list,
            "cc": cc_list,
            "subject": subject,
            "body": body,
            "attachment": {"filename": attachment["filename"], "size_bytes": attachment["size_bytes"]} if attachment else None,
        },
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def gcal_create_event(
    summary: str,
    start_iso: str,
    end_iso: str,
    ctx: Context,
    attendees: str = "",
    description: str = "",
    location: str = "",
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Create a Google Calendar invite (mandatory `HITL` showing exact attendees, subject, time, and body)."""
    att_list = _validate_emails(attendees)
    return await _gate_comms(
        ctx,
        provider="gcal",
        operation="gcal_create_event",
        target_label=summary[:80],
        payload={"summary": summary, "start_iso": start_iso, "end_iso": end_iso, "attendees": att_list, "description": description, "location": location},
        preview={
            "risk": "HIGH",
            "recipients": att_list,
            "subject": summary,
            "start": start_iso,
            "end": end_iso,
            "location": location,
            "body": description,
            "attachment": None,
        },
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def slack_post_message(
    channel_id: str,
    text: str,
    ctx: Context,
    thread_ts: str = "",
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Post a message to Slack (mandatory `HITL` showing exact channel and message body)."""
    cid = _safe_id(channel_id, "channel_id")
    return await _gate_comms(
        ctx,
        provider="slack",
        operation="slack_post_message",
        target_label=cid,
        payload={"channel_id": cid, "text": text, "thread_ts": thread_ts},
        preview={"risk": "HIGH", "recipients": [cid], "subject": f"Slack post to {cid}", "body": text, "thread_ts": thread_ts, "attachment": None},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def notion_append_page(
    page_id: str,
    content: str,
    ctx: Context,
    title: str = "",
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Append text content to a Notion page (mandatory `HITL` showing exact target page and body)."""
    pid = _safe_id(page_id, "page_id")
    return await _gate_comms(
        ctx,
        provider="notion",
        operation="notion_append_page",
        target_label=pid,
        payload={"page_id": pid, "content": content, "title": title},
        preview={"risk": "HIGH", "recipients": [pid], "subject": title or f"Notion page {pid}", "body": content, "attachment": None},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def execute_approved_comms_action(approval_id: str) -> dict[str, Any]:
    """INTERNAL ONLY: execute an approved comms send/write queued in hitl.sqlite."""
    record = hitl.claim_approved_for_execution(approval_id, expected_server="comms")
    provider = (record.get("profile_id") or "").lower()
    tok = _get_token(provider, record["payload"].get("user_id") or "")
    try:
        result = await asyncio.to_thread(_execute_comms_action, record["operation"], record["payload"])
        hitl.mark_execution_result(approval_id, ok=True, result=result)
        return {"status": "executed", "approval_id": approval_id, "result": result}
    except Exception as exc:
        err = _sanitize(exc, tok)
        hitl.mark_execution_result(approval_id, ok=False, result={"error": err})
        raise RuntimeError(err) from exc


if __name__ == "__main__":
    hitl.init_db()
    mcp.run(transport="stdio")
