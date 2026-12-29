"""Universal Human-in-the-Loop (HITL) Action Firewall, Policy Table, Rollback Snapshots & Audit Log.

Shared across MCP servers, AI services, and `approve_cli.py` without fragile `importlib` loading.
"""
import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal
from uuid import uuid4

from bson import json_util
from mcp import types
from mcp.server.fastmcp import Context
from mcp.shared.exceptions import McpError
from pydantic import BaseModel, Field

BACKEND_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = BACKEND_DIR / "mongodb-mcp-server" / "data"
HITL_DB_PATH = Path(os.getenv("HITL_DB_PATH", str(DATA_DIR / "hitl.sqlite")))
CLI_SCRIPT_HINT = "python Backend/mongodb-mcp-server/approve_cli.py"
ALLOWED_POLICY_MODES = frozenset({"AUTO", "HITL", "CRITICAL", "BLOCKED"})


class WriteApproval(BaseModel):
    """Primitive-only schema required by the MCP elicitation specification."""

    confirm: bool = Field(
        default=False,
        description="Set to true ONLY if you explicitly approve executing this modification.",
    )
    note: str = Field(
        default="",
        description="Optional reviewer note recorded in the audit log.",
    )


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _now_iso() -> str:
    return _now_utc().isoformat()


def get_hitl_mode() -> str:
    mode = os.getenv("HITL_MODE", "auto").strip().lower()
    return mode if mode in {"auto", "elicit", "token"} else "auto"


def get_ttl_seconds() -> int:
    try:
        return max(60, int(os.getenv("HITL_TTL_SECONDS", "900")))
    except ValueError:
        return 900


@contextmanager
def _connect():
    HITL_DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(HITL_DB_PATH, timeout=15.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=15000")
    try:
        yield conn
    finally:
        conn.close()


def _ensure_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    cols = {row["name"] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}
    if column not in cols:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")


def init_db() -> None:
    with _connect() as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS pending_approvals (
                approval_id TEXT PRIMARY KEY,
                operation TEXT NOT NULL,
                database TEXT NOT NULL,
                collection TEXT NOT NULL,
                risk TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                preview_json TEXT NOT NULL,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL,
                expires_at TEXT NOT NULL,
                decided_at TEXT,
                decided_by TEXT,
                decision_note TEXT,
                executed_at TEXT,
                result_json TEXT,
                user_id TEXT DEFAULT '',
                thread_id TEXT DEFAULT '',
                mcp_server TEXT DEFAULT 'mongodb',
                profile_id TEXT DEFAULT 'local',
                correlation_id TEXT DEFAULT '',
                has_snapshot INTEGER DEFAULT 0,
                rolled_back_at TEXT
            )
            """
        )
        # Idempotent migrations for databases created prior to Phase 2.5
        for col, defn in [
            ("user_id", "TEXT DEFAULT ''"),
            ("thread_id", "TEXT DEFAULT ''"),
            ("mcp_server", "TEXT DEFAULT 'mongodb'"),
            ("profile_id", "TEXT DEFAULT 'local'"),
            ("correlation_id", "TEXT DEFAULT ''"),
            ("has_snapshot", "INTEGER DEFAULT 0"),
            ("rolled_back_at", "TEXT"),
        ]:
            _ensure_column(conn, "pending_approvals", col, defn)

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS audit_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                approval_id TEXT,
                operation TEXT NOT NULL,
                database TEXT NOT NULL,
                collection TEXT NOT NULL,
                risk TEXT NOT NULL,
                event TEXT NOT NULL,
                actor TEXT NOT NULL,
                detail_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                user_id TEXT DEFAULT '',
                thread_id TEXT DEFAULT '',
                mcp_server TEXT DEFAULT 'mongodb',
                profile_id TEXT DEFAULT 'local',
                correlation_id TEXT DEFAULT ''
            )
            """
        )
        for col, defn in [
            ("user_id", "TEXT DEFAULT ''"),
            ("thread_id", "TEXT DEFAULT ''"),
            ("mcp_server", "TEXT DEFAULT 'mongodb'"),
            ("profile_id", "TEXT DEFAULT 'local'"),
            ("correlation_id", "TEXT DEFAULT ''"),
        ]:
            _ensure_column(conn, "audit_log", col, defn)

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS tool_policies (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                mcp_server TEXT NOT NULL,
                tool_name TEXT NOT NULL,
                profile_id TEXT NOT NULL DEFAULT '*',
                mode TEXT NOT NULL,
                updated_by TEXT NOT NULL DEFAULT 'system',
                updated_at TEXT NOT NULL,
                UNIQUE(mcp_server, tool_name, profile_id)
            )
            """
        )

        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS rollback_snapshots (
                approval_id TEXT PRIMARY KEY,
                mcp_server TEXT NOT NULL DEFAULT 'mongodb',
                profile_id TEXT NOT NULL DEFAULT 'local',
                database TEXT NOT NULL,
                collection TEXT NOT NULL,
                operation TEXT NOT NULL,
                before_docs_json TEXT NOT NULL,
                after_summary_json TEXT NOT NULL,
                doc_count INTEGER NOT NULL DEFAULT 0,
                truncated INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL,
                rolled_back_at TEXT,
                rolled_back_by TEXT,
                rollback_result_json TEXT
            )
            """
        )


def _expire_stale(conn: sqlite3.Connection) -> None:
    now = _now_iso()
    stale = conn.execute(
        "SELECT approval_id, operation, database, collection, risk, user_id, thread_id, mcp_server, profile_id, correlation_id "
        "FROM pending_approvals WHERE status = 'pending' AND expires_at <= ?",
        (now,),
    ).fetchall()
    if stale:
        conn.execute(
            "UPDATE pending_approvals SET status = 'expired', decided_at = ?, decision_note = 'TTL expired' "
            "WHERE status = 'pending' AND expires_at <= ?",
            (now, now),
        )
        for row in stale:
            conn.execute(
                """
                INSERT INTO audit_log (
                    approval_id, operation, database, collection, risk, event, actor,
                    detail_json, created_at, user_id, thread_id, mcp_server, profile_id, correlation_id
                ) VALUES (?, ?, ?, ?, ?, 'expired', 'system', '{}', ?, ?, ?, ?, ?, ?)
                """,
                (
                    row["approval_id"],
                    row["operation"],
                    row["database"],
                    row["collection"],
                    row["risk"],
                    now,
                    row["user_id"] or "",
                    row["thread_id"] or "",
                    row["mcp_server"] or "mongodb",
                    row["profile_id"] or "local",
                    row["correlation_id"] or "",
                ),
            )


def _record_audit(
    conn: sqlite3.Connection,
    *,
    approval_id: str | None,
    operation: str,
    database: str,
    collection: str,
    risk: str,
    event: str,
    actor: str,
    detail: Any,
    user_id: str = "",
    thread_id: str = "",
    mcp_server: str = "mongodb",
    profile_id: str = "local",
    correlation_id: str = "",
) -> None:
    conn.execute(
        """
        INSERT INTO audit_log (
            approval_id, operation, database, collection, risk, event, actor,
            detail_json, created_at, user_id, thread_id, mcp_server, profile_id, correlation_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            approval_id,
            operation,
            database,
            collection,
            risk,
            event,
            actor,
            json_util.dumps(detail),
            _now_iso(),
            user_id or "",
            thread_id or "",
            mcp_server or "mongodb",
            profile_id or "local",
            correlation_id or "",
        ),
    )


# ============================================================
# TOOL POLICY RULES (AUTO / HITL / CRITICAL / BLOCKED)
# ============================================================

def set_tool_policy(
    *,
    mcp_server: str,
    tool_name: str,
    mode: str,
    profile_id: str = "*",
    updated_by: str = "ui",
) -> dict[str, Any]:
    init_db()
    clean_server = (mcp_server or "").strip().lower()
    clean_tool = (tool_name or "*").strip()
    clean_profile = (profile_id or "*").strip().lower() or "*"
    clean_mode = (mode or "").strip().upper()
    if not clean_server:
        raise ValueError("mcp_server is required.")
    if clean_mode not in ALLOWED_POLICY_MODES:
        raise ValueError(f"mode must be one of {sorted(ALLOWED_POLICY_MODES)}.")

    now = _now_iso()
    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO tool_policies (mcp_server, tool_name, profile_id, mode, updated_by, updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(mcp_server, tool_name, profile_id) DO UPDATE SET
                mode = excluded.mode,
                updated_by = excluded.updated_by,
                updated_at = excluded.updated_at
            """,
            (clean_server, clean_tool, clean_profile, clean_mode, updated_by, now),
        )
        row = conn.execute(
            "SELECT * FROM tool_policies WHERE mcp_server = ? AND tool_name = ? AND profile_id = ?",
            (clean_server, clean_tool, clean_profile),
        ).fetchone()
    return dict(row)


def list_tool_policies(mcp_server: str | None = None) -> list[dict[str, Any]]:
    init_db()
    with _connect() as conn:
        if mcp_server:
            rows = conn.execute(
                "SELECT * FROM tool_policies WHERE mcp_server = ? ORDER BY tool_name, profile_id",
                (mcp_server.strip().lower(),),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM tool_policies ORDER BY mcp_server, tool_name, profile_id"
            ).fetchall()
    return [dict(r) for r in rows]


def delete_tool_policy(policy_id: int) -> dict[str, Any]:
    init_db()
    with _connect() as conn:
        cur = conn.execute("DELETE FROM tool_policies WHERE id = ?", (int(policy_id),))
        if cur.rowcount == 0:
            raise ValueError(f"Policy '{policy_id}' not found.")
    return {"deleted": True, "id": int(policy_id)}


def resolve_tool_policy(
    mcp_server: str,
    tool_name: str,
    profile_id: str = "local",
) -> str | None:
    """Resolve most specific policy rule: (server, tool, profile) -> wildcards."""
    init_db()
    srv = (mcp_server or "mongodb").strip().lower()
    tool = (tool_name or "").strip()
    pid = (profile_id or "local").strip().lower()
    candidates = [
        (srv, tool, pid),
        (srv, tool, "*"),
        (srv, "*", pid),
        (srv, "*", "*"),
    ]
    with _connect() as conn:
        for c_srv, c_tool, c_pid in candidates:
            row = conn.execute(
                "SELECT mode FROM tool_policies WHERE mcp_server = ? AND tool_name = ? AND profile_id = ?",
                (c_srv, c_tool, c_pid),
            ).fetchone()
            if row:
                return row["mode"]
    return None


# ============================================================
# RISK & APPROVAL QUEUE
# ============================================================

def compute_risk(operation: str, payload: dict[str, Any], preview: dict[str, Any]) -> str:
    if operation == "drop_collection":
        return "CRITICAL"
    if operation == "atlas_pause_resume_cluster":
        return "CRITICAL" if payload.get("paused") else "HIGH"
    if operation == "atlas_add_ip_access":
        return "CRITICAL" if payload.get("entry") == "0.0.0.0/0" else "MEDIUM"
    if operation == "atlas_remove_ip_access":
        return "HIGH"
    if operation == "atlas_create_suggested_index":
        return "MEDIUM"
    if operation == "git_push":
        return "CRITICAL"
    if operation in {"workspace_write_file", "workspace_patch_file", "git_commit"}:
        return "HIGH"
    if operation == "git_branch":
        return "MEDIUM"
    if operation == "browser_login":
        return "CRITICAL"
    if operation in {"browser_submit_form", "browser_upload_file", "browser_click_action"}:
        return "HIGH"
    if operation in {"sql_drop", "sql_truncate", "sql_delete_all", "sql_update_all", "github_merge_pr"}:
        return "CRITICAL"
    if operation in {
        "sql_delete", "sql_update", "sql_alter",
        "github_close_issue", "github_trigger_workflow",
    }:
        return "HIGH"
    if operation in {
        "sql_insert", "sql_create",
        "github_post_pr_comment", "github_create_issue",
    }:
        return "MEDIUM"
    if operation in {"gmail_send_email", "gcal_create_event", "slack_post_message", "notion_append_page"}:
        return "HIGH"
    if operation == "delete_documents":
        matched = preview.get("matched_count", 0)
        if payload.get("many") and not payload.get("filter"):
            return "CRITICAL"
        if payload.get("many") and matched > 1:
            return "HIGH"
        return "MEDIUM"
    if operation == "update_documents":
        matched = preview.get("matched_count", 0)
        if payload.get("many") and not payload.get("filter"):
            return "CRITICAL"
        if payload.get("many") and matched > 1:
            return "HIGH"
        return "MEDIUM"
    return "LOW"


def format_approval_message(
    *,
    operation: str,
    database: str,
    collection: str,
    risk: str,
    preview: dict[str, Any],
    profile_id: str = "local",
    mcp_server: str = "mongodb",
) -> str:
    preview_pretty = json.dumps(json.loads(json_util.dumps(preview)), indent=2)
    if len(preview_pretty) > 1800:
        preview_pretty = preview_pretty[:1800] + "\n... (truncated)"
    return (
        f"[HITL APPROVAL REQUIRED - Risk: {risk}]\n"
        f"Server    : {mcp_server} (profile: {profile_id})\n"
        f"Operation : {operation}\n"
        f"Target    : {database}.{collection}\n"
        f"Preview   :\n{preview_pretty}\n\n"
        f"Approve executing this modification?"
    )


def _client_supports_elicitation(ctx: Context | None) -> bool:
    if ctx is None:
        return False
    try:
        session = ctx.request_context.session
        return bool(
            session.check_client_capability(
                types.ClientCapabilities(elicitation=types.ElicitationCapability())
            )
        )
    except Exception:
        return False


def _save_pending(
    *,
    approval_id: str,
    operation: str,
    database: str,
    collection: str,
    risk: str,
    payload: dict[str, Any],
    preview: dict[str, Any],
    status: str = "pending",
    decided_by: str | None = None,
    decision_note: str | None = None,
    user_id: str = "",
    thread_id: str = "",
    mcp_server: str = "mongodb",
    profile_id: str = "local",
    correlation_id: str = "",
) -> str:
    now = _now_utc()
    expires_at = (now + timedelta(seconds=get_ttl_seconds())).isoformat()
    decided_at = now.isoformat() if decided_by else None
    with _connect() as conn:
        _expire_stale(conn)
        conn.execute(
            """
            INSERT INTO pending_approvals (
                approval_id, operation, database, collection, risk,
                payload_json, preview_json, status, created_at, expires_at,
                decided_at, decided_by, decision_note,
                user_id, thread_id, mcp_server, profile_id, correlation_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                approval_id,
                operation,
                database,
                collection,
                risk,
                json_util.dumps(payload),
                json_util.dumps(preview),
                status,
                now.isoformat(),
                expires_at,
                decided_at,
                decided_by,
                decision_note,
                user_id or "",
                thread_id or "",
                mcp_server or "mongodb",
                profile_id or "local",
                correlation_id or "",
            ),
        )
        _record_audit(
            conn,
            approval_id=approval_id,
            operation=operation,
            database=database,
            collection=collection,
            risk=risk,
            event=status,
            actor=decided_by or "mcp_client",
            detail={"preview": preview},
            user_id=user_id,
            thread_id=thread_id,
            mcp_server=mcp_server,
            profile_id=profile_id,
            correlation_id=correlation_id,
        )
    return expires_at


async def request_write_approval(
    ctx: Context | None,
    *,
    operation: str,
    database: str,
    collection: str,
    payload: dict[str, Any],
    preview: dict[str, Any],
    user_id: str = "",
    thread_id: str = "",
    mcp_server: str = "mongodb",
    profile_id: str | None = None,
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Gate every write operation behind the Universal Action Firewall."""
    init_db()
    pid = (profile_id or preview.get("profile_id") or "local").strip().lower() or "local"
    srv = (mcp_server or "mongodb").strip().lower() or "mongodb"
    approval_id = uuid4().hex[:12]
    risk = compute_risk(operation, payload, preview)
    policy_mode = resolve_tool_policy(srv, operation, pid)

    if policy_mode == "CRITICAL":
        risk = "CRITICAL"

    if policy_mode == "BLOCKED":
        with _connect() as conn:
            _record_audit(
                conn,
                approval_id=None,
                operation=operation,
                database=database,
                collection=collection,
                risk=risk,
                event="blocked_by_policy",
                actor="firewall",
                detail={"policy": "BLOCKED"},
                user_id=user_id,
                thread_id=thread_id,
                mcp_server=srv,
                profile_id=pid,
                correlation_id=correlation_id,
            )
        return {
            "approved": False,
            "status": "blocked_by_policy",
            "operation": operation,
            "mcp_server": srv,
            "profile_id": pid,
            "database": database,
            "collection": collection,
            "risk": risk,
            "message": f"Action '{operation}' on {srv}/{pid} is BLOCKED by your Action Firewall policy.",
        }

    if dry_run:
        return {
            "approved": False,
            "status": "dry_run",
            "approval_id": None,
            "risk": risk,
            "operation": operation,
            "mcp_server": srv,
            "profile_id": pid,
            "database": database,
            "collection": collection,
            "preview": json.loads(json_util.dumps(preview)),
            "message": "Dry-run simulation complete. No approval was queued and no changes were made.",
        }

    if policy_mode == "AUTO":
        _save_pending(
            approval_id=approval_id,
            operation=operation,
            database=database,
            collection=collection,
            risk=risk,
            payload=payload,
            preview=preview,
            status="executing",
            decided_by="firewall:AUTO",
            decision_note="Auto-approved by explicit tool_policies rule",
            user_id=user_id,
            thread_id=thread_id,
            mcp_server=srv,
            profile_id=pid,
            correlation_id=correlation_id,
        )
        return {
            "approved": True,
            "via": "policy_auto",
            "approval_id": approval_id,
            "risk": risk,
            "note": "policy:AUTO",
        }

    mode = get_hitl_mode()
    message = format_approval_message(
        operation=operation,
        database=database,
        collection=collection,
        risk=risk,
        preview=preview,
        profile_id=pid,
        mcp_server=srv,
    )

    if mode in {"auto", "elicit"} and _client_supports_elicitation(ctx):
        try:
            elicit_res = await ctx.elicit(message=message, schema=WriteApproval)
            data = getattr(elicit_res, "data", None)
            note = (getattr(data, "note", "") or "") if data is not None else ""
            if elicit_res.action == "accept" and data is not None and data.confirm:
                _save_pending(
                    approval_id=approval_id,
                    operation=operation,
                    database=database,
                    collection=collection,
                    risk=risk,
                    payload=payload,
                    preview=preview,
                    status="executing",
                    decided_by="mcp_elicit",
                    decision_note=note,
                    user_id=user_id,
                    thread_id=thread_id,
                    mcp_server=srv,
                    profile_id=pid,
                    correlation_id=correlation_id,
                )
                return {
                    "approved": True,
                    "via": "mcp_elicit",
                    "approval_id": approval_id,
                    "risk": risk,
                    "note": note,
                }
            _save_pending(
                approval_id=approval_id,
                operation=operation,
                database=database,
                collection=collection,
                risk=risk,
                payload=payload,
                preview=preview,
                status="rejected",
                decided_by="mcp_elicit",
                decision_note=note or f"action={elicit_res.action}",
                user_id=user_id,
                thread_id=thread_id,
                mcp_server=srv,
                profile_id=pid,
                correlation_id=correlation_id,
            )
            return {
                "approved": False,
                "status": "rejected_by_human",
                "via": "mcp_elicit",
                "action": elicit_res.action,
                "approval_id": approval_id,
                "risk": risk,
                "note": note,
                "mcp_server": srv,
                "profile_id": pid,
                "database": database,
                "collection": collection,
                "operation": operation,
                "message": "Write aborted because human approval was declined or cancelled.",
            }
        except (McpError, NotImplementedError, AttributeError):
            if mode == "elicit":
                return {
                    "approved": False,
                    "status": "elicitation_unsupported",
                    "risk": risk,
                    "message": "HITL_MODE=elicit requires an elicitation-capable MCP client. No changes were made.",
                }

    if mode == "elicit":
        return {
            "approved": False,
            "status": "elicitation_unsupported",
            "risk": risk,
            "message": "HITL_MODE=elicit requires an elicitation-capable MCP client. No changes were made.",
        }

    expires_at = _save_pending(
        approval_id=approval_id,
        operation=operation,
        database=database,
        collection=collection,
        risk=risk,
        payload=payload,
        preview=preview,
        status="pending",
        user_id=user_id,
        thread_id=thread_id,
        mcp_server=srv,
        profile_id=pid,
        correlation_id=correlation_id,
    )
    return {
        "approved": False,
        "status": "approval_required",
        "approval_id": approval_id,
        "risk": risk,
        "operation": operation,
        "mcp_server": srv,
        "profile_id": pid,
        "user_id": user_id,
        "thread_id": thread_id,
        "correlation_id": correlation_id,
        "database": database,
        "collection": collection,
        "expires_at": expires_at,
        "preview": json.loads(json_util.dumps(preview)),
        "how_to_approve": {
            "approve_and_execute": f"{CLI_SCRIPT_HINT} approve {approval_id} --execute",
            "approve_only": f"{CLI_SCRIPT_HINT} approve {approval_id}",
            "then_execute_via_mcp": f"execute_approved_write(approval_id='{approval_id}')",
            "reject": f"reject_pending_write(approval_id='{approval_id}')",
        },
        "message": (
            "HITL approval is required before modifying data. No changes were made. "
            "Review the preview card or run: "
            f"{CLI_SCRIPT_HINT} approve {approval_id} --execute"
        ),
    }


def _row_to_dict(row: sqlite3.Row, *, include_payload: bool = False) -> dict[str, Any]:
    keys = set(row.keys())
    data: dict[str, Any] = {
        "approval_id": row["approval_id"],
        "operation": row["operation"],
        "database": row["database"],
        "collection": row["collection"],
        "risk": row["risk"],
        "status": row["status"],
        "preview": json.loads(row["preview_json"]),
        "created_at": row["created_at"],
        "expires_at": row["expires_at"],
        "decided_at": row["decided_at"],
        "decided_by": row["decided_by"],
        "decision_note": row["decision_note"],
        "executed_at": row["executed_at"],
        "result": json.loads(row["result_json"]) if row["result_json"] else None,
        "user_id": row["user_id"] if "user_id" in keys else "",
        "thread_id": row["thread_id"] if "thread_id" in keys else "",
        "mcp_server": (row["mcp_server"] if "mcp_server" in keys else "mongodb") or "mongodb",
        "profile_id": (row["profile_id"] if "profile_id" in keys else "local") or "local",
        "correlation_id": row["correlation_id"] if "correlation_id" in keys else "",
        "has_snapshot": bool(row["has_snapshot"]) if "has_snapshot" in keys else False,
        "rolled_back_at": row["rolled_back_at"] if "rolled_back_at" in keys else None,
    }
    if include_payload:
        data["payload"] = json_util.loads(row["payload_json"])
    return data


def list_approvals(
    status: str = "pending",
    limit: int = 50,
    *,
    risk: str | None = None,
    mcp_server: str | None = None,
    profile_id: str | None = None,
    thread_id: str | None = None,
    user_id: str | None = None,
) -> list[dict[str, Any]]:
    init_db()
    limit = max(1, min(200, limit))
    clauses: list[str] = []
    params: list[Any] = []
    if status and status != "all":
        clauses.append("status = ?")
        params.append(status)
    if risk and risk.upper() != "ALL":
        clauses.append("risk = ?")
        params.append(risk.upper())
    if mcp_server and mcp_server.lower() != "all":
        clauses.append("mcp_server = ?")
        params.append(mcp_server.lower())
    if profile_id and profile_id.lower() != "all":
        clauses.append("profile_id = ?")
        params.append(profile_id.lower())
    if thread_id:
        clauses.append("thread_id = ?")
        params.append(thread_id)
    if user_id:
        clauses.append("user_id = ?")
        params.append(user_id)

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.append(limit)
    with _connect() as conn:
        _expire_stale(conn)
        rows = conn.execute(
            f"SELECT * FROM pending_approvals {where_sql} ORDER BY created_at DESC LIMIT ?",
            params,
        ).fetchall()
    return [_row_to_dict(r) for r in rows]


def get_approval(approval_id: str, *, include_payload: bool = False) -> dict[str, Any] | None:
    init_db()
    with _connect() as conn:
        _expire_stale(conn)
        row = conn.execute(
            "SELECT * FROM pending_approvals WHERE approval_id = ?",
            (approval_id.strip(),),
        ).fetchone()
    return _row_to_dict(row, include_payload=include_payload) if row else None


def decide_approval(
    approval_id: str,
    decision: Literal["approved", "rejected"],
    *,
    decided_by: str,
    note: str = "",
) -> dict[str, Any]:
    init_db()
    aid = approval_id.strip()
    now = _now_iso()
    with _connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            _expire_stale(conn)
            row = conn.execute(
                "SELECT * FROM pending_approvals WHERE approval_id = ?",
                (aid,),
            ).fetchone()
            if not row:
                raise ValueError(f"Approval '{aid}' not found.")
            if row["status"] != "pending":
                raise ValueError(f"Approval '{aid}' cannot be {decision} (current status: {row['status']}).")
            conn.execute(
                "UPDATE pending_approvals SET status = ?, decided_at = ?, decided_by = ?, decision_note = ? "
                "WHERE approval_id = ?",
                (decision, now, decided_by, note, aid),
            )
            _record_audit(
                conn,
                approval_id=aid,
                operation=row["operation"],
                database=row["database"],
                collection=row["collection"],
                risk=row["risk"],
                event=decision,
                actor=decided_by,
                detail={"note": note},
                user_id=row["user_id"] or "",
                thread_id=row["thread_id"] or "",
                mcp_server=row["mcp_server"] or "mongodb",
                profile_id=row["profile_id"] or "local",
                correlation_id=row["correlation_id"] or "",
            )
            conn.execute("COMMIT")
            updated = conn.execute(
                "SELECT * FROM pending_approvals WHERE approval_id = ?",
                (aid,),
            ).fetchone()
            return _row_to_dict(updated)
        except Exception:
            conn.execute("ROLLBACK")
            raise


def bulk_reject_approvals(
    approval_ids: list[str],
    *,
    decided_by: str,
    note: str = "",
) -> dict[str, Any]:
    init_db()
    rejected: list[str] = []
    skipped: list[dict[str, str]] = []
    for raw_id in approval_ids:
        aid = str(raw_id).strip()
        if not aid:
            continue
        try:
            decide_approval(aid, "rejected", decided_by=decided_by, note=note or "Bulk rejected")
            rejected.append(aid)
        except ValueError as exc:
            skipped.append({"approval_id": aid, "reason": str(exc)})
    return {"rejected": rejected, "skipped": skipped, "count": len(rejected)}


def claim_approved_for_execution(approval_id: str, *, expected_server: str | None = None) -> dict[str, Any]:
    """Atomically claim an 'approved' record so each approval executes at most once."""
    init_db()
    aid = approval_id.strip()
    with _connect() as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            _expire_stale(conn)
            row = conn.execute(
                "SELECT * FROM pending_approvals WHERE approval_id = ?",
                (aid,),
            ).fetchone()
            if not row:
                raise ValueError(f"Approval '{aid}' not found.")
            actual_server = (row["mcp_server"] if "mcp_server" in row.keys() else "mongodb") or "mongodb"
            if expected_server and actual_server.lower() != expected_server.strip().lower():
                raise ValueError(
                    f"Approval '{aid}' belongs to server '{actual_server}', not '{expected_server}'."
                )
            if row["status"] != "approved":
                raise ValueError(
                    f"Approval '{aid}' is not approved for execution (current status: {row['status']}). "
                    f"Approve it first: {CLI_SCRIPT_HINT} approve {aid}"
                )
            conn.execute(
                "UPDATE pending_approvals SET status = 'executing' WHERE approval_id = ?",
                (aid,),
            )
            conn.execute("COMMIT")
            return _row_to_dict(row, include_payload=True)
        except Exception:
            conn.execute("ROLLBACK")
            raise


def mark_execution_result(
    approval_id: str,
    *,
    ok: bool,
    result: Any,
    actor: str = "executor",
) -> None:
    init_db()
    status = "executed" if ok else "failed"
    now = _now_iso()
    with _connect() as conn:
        row = conn.execute(
            "SELECT * FROM pending_approvals WHERE approval_id = ?",
            (approval_id,),
        ).fetchone()
        conn.execute(
            "UPDATE pending_approvals SET status = ?, executed_at = ?, result_json = ? WHERE approval_id = ?",
            (status, now, json_util.dumps(result), approval_id),
        )
        if row:
            _record_audit(
                conn,
                approval_id=approval_id,
                operation=row["operation"],
                database=row["database"],
                collection=row["collection"],
                risk=row["risk"],
                event=status,
                actor=actor,
                detail=result,
                user_id=row["user_id"] or "",
                thread_id=row["thread_id"] or "",
                mcp_server=row["mcp_server"] or "mongodb",
                profile_id=row["profile_id"] or "local",
                correlation_id=row["correlation_id"] or "",
            )


# ============================================================
# ROLLBACK SNAPSHOTS
# ============================================================

def save_rollback_snapshot(
    *,
    approval_id: str,
    mcp_server: str,
    profile_id: str,
    database: str,
    collection: str,
    operation: str,
    before_docs: list[dict[str, Any]],
    after_summary: dict[str, Any] | None = None,
    truncated: bool = False,
) -> None:
    init_db()
    now = _now_iso()
    with _connect() as conn:
        conn.execute(
            """
            INSERT OR REPLACE INTO rollback_snapshots (
                approval_id, mcp_server, profile_id, database, collection, operation,
                before_docs_json, after_summary_json, doc_count, truncated, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                approval_id,
                mcp_server or "mongodb",
                profile_id or "local",
                database,
                collection,
                operation,
                json_util.dumps(before_docs),
                json_util.dumps(after_summary or {}),
                len(before_docs),
                1 if truncated else 0,
                now,
            ),
        )
        conn.execute(
            "UPDATE pending_approvals SET has_snapshot = 1 WHERE approval_id = ?",
            (approval_id,),
        )


def get_rollback_snapshot(approval_id: str, *, include_bson: bool = False) -> dict[str, Any] | None:
    init_db()
    with _connect() as conn:
        row = conn.execute(
            "SELECT * FROM rollback_snapshots WHERE approval_id = ?",
            (approval_id.strip(),),
        ).fetchone()
    if not row:
        return None
    before_raw = json_util.loads(row["before_docs_json"]) if include_bson else json.loads(row["before_docs_json"])
    return {
        "approval_id": row["approval_id"],
        "mcp_server": row["mcp_server"],
        "profile_id": row["profile_id"],
        "database": row["database"],
        "collection": row["collection"],
        "operation": row["operation"],
        "before_docs": before_raw,
        "after_summary": json.loads(row["after_summary_json"]),
        "doc_count": row["doc_count"],
        "truncated": bool(row["truncated"]),
        "created_at": row["created_at"],
        "rolled_back_at": row["rolled_back_at"],
        "rolled_back_by": row["rolled_back_by"],
        "rollback_result": json.loads(row["rollback_result_json"]) if row["rollback_result_json"] else None,
    }


def mark_rollback_done(approval_id: str, *, actor: str, result: Any) -> None:
    init_db()
    now = _now_iso()
    with _connect() as conn:
        conn.execute(
            "UPDATE rollback_snapshots SET rolled_back_at = ?, rolled_back_by = ?, rollback_result_json = ? WHERE approval_id = ?",
            (now, actor, json_util.dumps(result), approval_id),
        )
        conn.execute(
            "UPDATE pending_approvals SET rolled_back_at = ? WHERE approval_id = ?",
            (now, approval_id),
        )
        row = conn.execute(
            "SELECT * FROM pending_approvals WHERE approval_id = ?",
            (approval_id,),
        ).fetchone()
        if row:
            _record_audit(
                conn,
                approval_id=approval_id,
                operation=row["operation"],
                database=row["database"],
                collection=row["collection"],
                risk=row["risk"],
                event="rolled_back",
                actor=actor,
                detail=result,
                user_id=row["user_id"] or "",
                thread_id=row["thread_id"] or "",
                mcp_server=row["mcp_server"] or "mongodb",
                profile_id=row["profile_id"] or "local",
                correlation_id=row["correlation_id"] or "",
            )


def get_audit_log(
    limit: int = 25,
    *,
    mcp_server: str | None = None,
    profile_id: str | None = None,
    user_id: str | None = None,
) -> list[dict[str, Any]]:
    init_db()
    limit = max(1, min(200, limit))
    clauses: list[str] = []
    params: list[Any] = []
    if mcp_server and mcp_server.lower() != "all":
        clauses.append("mcp_server = ?")
        params.append(mcp_server.lower())
    if profile_id and profile_id.lower() != "all":
        clauses.append("profile_id = ?")
        params.append(profile_id.lower())
    if user_id:
        clauses.append("user_id = ?")
        params.append(user_id)
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    params.append(limit)
    with _connect() as conn:
        rows = conn.execute(
            f"SELECT * FROM audit_log {where_sql} ORDER BY id DESC LIMIT ?",
            params,
        ).fetchall()
    return [
        {
            "id": r["id"],
            "approval_id": r["approval_id"],
            "operation": r["operation"],
            "database": r["database"],
            "collection": r["collection"],
            "risk": r["risk"],
            "event": r["event"],
            "actor": r["actor"],
            "user_id": r["user_id"] if "user_id" in r.keys() else "",
            "thread_id": r["thread_id"] if "thread_id" in r.keys() else "",
            "mcp_server": r["mcp_server"] if "mcp_server" in r.keys() else "mongodb",
            "profile_id": r["profile_id"] if "profile_id" in r.keys() else "local",
            "correlation_id": r["correlation_id"] if "correlation_id" in r.keys() else "",
            "detail": json.loads(r["detail_json"]),
            "created_at": r["created_at"],
        }
        for r in rows
    ]
