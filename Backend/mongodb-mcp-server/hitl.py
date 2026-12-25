"""Dual-layer Human-in-the-Loop (HITL) approval gate and SQLite audit log.

Read-only tools never invoke this module.
Every write/modification tool calls `request_write_approval(...)` first:
  1. In `HITL_MODE=auto` (default): attempts native MCP elicitation (`ctx.elicit`)
     so an elicitation-capable client prompts the human directly. If the client does
     not support elicitation, it fails closed and records a persistent pending
     approval in SQLite (`data/hitl.sqlite`) for out-of-band approval via
     `approve_cli.py`.
  2. In `HITL_MODE=elicit`: requires native MCP elicitation; fails closed if unsupported.
  3. In `HITL_MODE=token`: always queues writes in SQLite for `approve_cli.py`.
"""
import json
import os
import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal
from uuid import uuid4

from bson import json_util
from mcp import types
from mcp.server.fastmcp import Context
from mcp.shared.exceptions import McpError
from pydantic import BaseModel, Field

DATA_DIR = Path(__file__).resolve().parent / "data"
HITL_DB_PATH = DATA_DIR / "hitl.sqlite"
CLI_SCRIPT_HINT = "python Backend/mongodb-mcp-server/approve_cli.py"


class WriteApproval(BaseModel):
    """Primitive-only schema required by the MCP elicitation specification."""

    confirm: bool = Field(
        default=False,
        description="Set to true ONLY if you explicitly approve executing this MongoDB modification.",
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


def _connect() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(HITL_DB_PATH, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    return conn


def init_db() -> None:
    with _connect() as conn:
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
                result_json TEXT
            )
            """
        )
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
                created_at TEXT NOT NULL
            )
            """
        )


def _expire_stale(conn: sqlite3.Connection) -> None:
    now = _now_iso()
    stale = conn.execute(
        "SELECT approval_id, operation, database, collection, risk "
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
                INSERT INTO audit_log (approval_id, operation, database, collection, risk, event, actor, detail_json, created_at)
                VALUES (?, ?, ?, ?, ?, 'expired', 'system', '{}', ?)
                """,
                (row["approval_id"], row["operation"], row["database"], row["collection"], row["risk"], now),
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
) -> None:
    conn.execute(
        """
        INSERT INTO audit_log (approval_id, operation, database, collection, risk, event, actor, detail_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        ),
    )


def compute_risk(operation: str, payload: dict[str, Any], preview: dict[str, Any]) -> str:
    if operation == "drop_collection":
        return "CRITICAL"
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
) -> str:
    preview_pretty = json.dumps(json.loads(json_util.dumps(preview)), indent=2)
    if len(preview_pretty) > 1800:
        preview_pretty = preview_pretty[:1800] + "\n... (truncated)"
    return (
        f"[HITL APPROVAL REQUIRED - Risk: {risk}]\n"
        f"Operation : {operation}\n"
        f"Target    : {database}.{collection}\n"
        f"Preview   :\n{preview_pretty}\n\n"
        f"Approve executing this MongoDB modification?"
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
                decided_at, decided_by, decision_note
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
) -> dict[str, Any]:
    """Gate every MongoDB write operation behind Human-in-the-Loop approval."""
    init_db()
    approval_id = uuid4().hex[:12]
    risk = compute_risk(operation, payload, preview)
    mode = get_hitl_mode()
    message = format_approval_message(
        operation=operation,
        database=database,
        collection=collection,
        risk=risk,
        preview=preview,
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
                )
                return {
                    "approved": True,
                    "via": "mcp_elicit",
                    "approval_id": approval_id,
                    "risk": risk,
                    "note": note,
                }
            # Note: use getattr(elicit_res, "data", None) above so Declined/Cancelled never raise AttributeError.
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
            )
            return {
                "approved": False,
                "status": "rejected_by_human",
                "via": "mcp_elicit",
                "action": elicit_res.action,
                "approval_id": approval_id,
                "risk": risk,
                "note": note,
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
                    "message": (
                        "HITL_MODE=elicit requires an elicitation-capable MCP client. "
                        "No changes were made."
                    ),
                }
            # In `auto` mode, fall through to out-of-band pending approval queue.

    if mode == "elicit":
        return {
            "approved": False,
            "status": "elicitation_unsupported",
            "risk": risk,
            "message": (
                "HITL_MODE=elicit requires an elicitation-capable MCP client. "
                "No changes were made."
            ),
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
    )
    return {
        "approved": False,
        "status": "approval_required",
        "approval_id": approval_id,
        "risk": risk,
        "operation": operation,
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
            "HITL approval is required before modifying MongoDB. No changes were made. "
            "Show the preview above to the user and ask them to approve in a terminal "
            f"using: {CLI_SCRIPT_HINT} approve {approval_id} --execute"
        ),
    }


def _row_to_dict(row: sqlite3.Row, *, include_payload: bool = False) -> dict[str, Any]:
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
    }
    if include_payload:
        data["payload"] = json_util.loads(row["payload_json"])
    return data


def list_approvals(status: str = "pending", limit: int = 50) -> list[dict[str, Any]]:
    init_db()
    limit = max(1, min(200, limit))
    with _connect() as conn:
        _expire_stale(conn)
        if status == "all":
            rows = conn.execute(
                "SELECT * FROM pending_approvals ORDER BY created_at DESC LIMIT ?",
                (limit,),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM pending_approvals WHERE status = ? ORDER BY created_at DESC LIMIT ?",
                (status, limit),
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


def claim_approved_for_execution(approval_id: str) -> dict[str, Any]:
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
            if row["status"] != "approved":
                raise ValueError(
                    f"Approval '{aid}' is not approved for execution (current status: {row['status']}). "
                    f"Approve it in a terminal first: {CLI_SCRIPT_HINT} approve {aid}"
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
            "SELECT operation, database, collection, risk FROM pending_approvals WHERE approval_id = ?",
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
            )


def get_audit_log(limit: int = 25) -> list[dict[str, Any]]:
    init_db()
    limit = max(1, min(200, limit))
    with _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM audit_log ORDER BY id DESC LIMIT ?",
            (limit,),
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
            "detail": json.loads(r["detail_json"]),
            "created_at": r["created_at"],
        }
        for r in rows
    ]
