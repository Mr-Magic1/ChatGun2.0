"""Human-in-the-Loop Action Firewall, Policy, Rollback & Audit Export endpoints.

Only explicit human actions hit these routes. The LLM never has access to them.
"""
import asyncio
import csv
import io
import sys
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

BACKEND_DIR = str(Path(__file__).resolve().parents[3])
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from app.logging_utils import get_logger  # noqa: E402
from app.mcp_client import call_tool  # noqa: E402
from app.utils.data_blocks import READ_ONLY_DB_TOOLS, extract_data_block  # noqa: E402
from shared import hitl_firewall as hitl  # noqa: E402

router = APIRouter(prefix="/db")
logger = get_logger("api.mongodb")


class ApproveRequest(BaseModel):
    confirm: bool = False
    confirm_id: str = ""
    user_id: str = "ui-user"
    is_admin: bool = False
    note: str = ""


class RejectRequest(BaseModel):
    user_id: str = "ui-user"
    is_admin: bool = False
    note: str = ""


class BulkRejectRequest(BaseModel):
    approval_ids: list[str] = Field(default_factory=list)
    user_id: str = "ui-user"
    is_admin: bool = False
    note: str = ""


class RollbackRequest(BaseModel):
    confirm: bool = False
    user_id: str = "ui-user"
    is_admin: bool = False


class PolicyRequest(BaseModel):
    mcp_server: str
    tool_name: str = "*"
    profile_id: str = "*"
    mode: str
    user_id: str = "ui-user"
    is_admin: bool = False


class ProfileTestRequest(BaseModel):
    profile_id: str = "local"
    label: str = ""
    env: str = "local"
    default_db: str | None = None
    policy: str | None = None
    allow_system_db_writes: bool = False
    max_query_limit: int = 100
    uri: str | None = None


class RerunQueryRequest(BaseModel):
    tool_name: str
    arguments: dict = Field(default_factory=dict)
    profile_id: str = "local"
    db_profile: ProfileTestRequest | None = None


@router.post("/query/rerun")
async def rerun_read_only_query(body: RerunQueryRequest):
    """Re-run a pinned widget's saved READ-ONLY MongoDB MCP query."""
    if body.tool_name not in READ_ONLY_DB_TOOLS:
        raise HTTPException(
            400, f"Tool '{body.tool_name}' is not allowed for dashboard refresh (read-only only)."
        )
    profile_id = (body.profile_id or "local").strip().lower() or "local"
    if body.db_profile and profile_id != "local" and body.db_profile.uri:
        await call_tool(
            "register_connection_profile",
            {
                "profile_id": profile_id,
                "uri": body.db_profile.uri,
                "default_db": body.db_profile.default_db,
                "label": body.db_profile.label or profile_id,
                "env": body.db_profile.env,
                "policy": body.db_profile.policy or "hitl_writes",
                "allow_system_db_writes": body.db_profile.allow_system_db_writes,
                "max_query_limit": body.db_profile.max_query_limit,
            },
            server="mongodb",
        )
    safe_args = dict(body.arguments or {})
    if body.tool_name in {"query_sql_read_only", "query_data_file", "list_sql_tables"}:
        obs = await call_tool(body.tool_name, safe_args, server="sql", timeout=45)
        block = extract_data_block(
            body.tool_name, safe_args, obs, profile_id=profile_id or "sql", block_id="refresh"
        )
    else:
        safe_args["profile_id"] = profile_id
        obs = await call_tool(body.tool_name, safe_args, server="mongodb", timeout=45)
        block = extract_data_block(body.tool_name, safe_args, obs, profile_id=profile_id, block_id="refresh")
    if not block:
        raise HTTPException(422, "Query returned no tabular rows to display.")
    return {"success": True, "data_block": block}


def _ensure_approval_access(record: dict | None, user_id: str, is_admin: bool) -> dict:
    if not record:
        raise HTTPException(404, "Approval record not found.")
    owner = (record.get("user_id") or "").strip()
    caller = (user_id or "").strip()
    if is_admin:
        return record
    if caller and owner != caller:
        raise HTTPException(403, "You do not have permission to access this approval.")
    return record


def _csv_cell(val) -> str:
    s = "" if val is None else str(val)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return f"'{s}"
    return s


async def _execute_approved(approval_id: str):
    current_pre = await asyncio.to_thread(hitl.get_approval, approval_id)
    srv = (current_pre or {}).get("mcp_server") or "mongodb"
    tool_map = {
        "sql": "execute_approved_sql_write",
        "github": "execute_approved_github_write",
        "workspace": "execute_approved_workspace_write",
        "browser": "execute_approved_browser_action",
        "comms": "execute_approved_comms_action",
    }
    tool_name = tool_map.get(srv, "execute_approved_write")
    try:
        return await call_tool(
            tool_name, {"approval_id": approval_id}, server=srv
        )
    except Exception as exc:
        logger.exception("Approved write execution failed", extra={"approval_id": approval_id})
        current = await asyncio.to_thread(hitl.get_approval, approval_id)
        if current and current.get("status") == "approved":
            raise HTTPException(
                502,
                f"Execution failed before claiming approval '{approval_id}': {exc}. "
                f"The record remains 'approved' and can be retried via POST /db/approvals/{approval_id}/retry.",
            )
        raise HTTPException(500, f"Execution failed for approval '{approval_id}': {exc}")


@router.get("/approvals")
async def list_approvals(
    status: str = "pending",
    limit: int = 50,
    risk: str | None = None,
    mcp_server: str | None = None,
    profile_id: str | None = None,
    thread_id: str | None = None,
    user_id: str | None = None,
    is_admin: bool = False,
):
    scoped_user = None if is_admin else ((user_id or "").strip() or None)
    approvals = await asyncio.to_thread(
        hitl.list_approvals,
        status=status,
        limit=limit,
        risk=risk,
        mcp_server=mcp_server,
        profile_id=profile_id,
        thread_id=thread_id,
        user_id=scoped_user,
    )
    return {"status_filter": status, "count": len(approvals), "approvals": approvals}


@router.get("/audit")
async def audit_log(
    limit: int = 25,
    mcp_server: str | None = None,
    profile_id: str | None = None,
    user_id: str | None = None,
    is_admin: bool = False,
):
    scoped_user = None if is_admin else ((user_id or "").strip() or None)
    entries = await asyncio.to_thread(
        hitl.get_audit_log, limit=limit, mcp_server=mcp_server, profile_id=profile_id, user_id=scoped_user
    )
    return {"count": len(entries), "entries": entries}


def _build_audit_csv(entries: list[dict]) -> bytes:
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([
        "id", "created_at", "event", "risk", "mcp_server", "profile_id",
        "operation", "database", "collection", "actor", "user_id",
        "thread_id", "correlation_id", "approval_id",
    ])
    for e in entries:
        writer.writerow([
            _csv_cell(e.get("id")), _csv_cell(e.get("created_at")), _csv_cell(e.get("event")), _csv_cell(e.get("risk")),
            _csv_cell(e.get("mcp_server")), _csv_cell(e.get("profile_id")), _csv_cell(e.get("operation")),
            _csv_cell(e.get("database")), _csv_cell(e.get("collection")), _csv_cell(e.get("actor")),
            _csv_cell(e.get("user_id")), _csv_cell(e.get("thread_id")), _csv_cell(e.get("correlation_id")),
            _csv_cell(e.get("approval_id")),
        ])
    return buf.getvalue().encode("utf-8")


def _build_audit_pdf(entries: list[dict]) -> bytes:
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import landscape, letter
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

    buf = io.BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=landscape(letter), leftMargin=24, rightMargin=24, topMargin=28, bottomMargin=28)
    styles = getSampleStyleSheet()
    story = [
        Paragraph("ChatGun HITL Action Firewall — Audit Report", styles["Title"]),
        Paragraph(f"Total entries included: {len(entries)}", styles["Normal"]),
        Spacer(1, 12),
    ]
    rows = [["Time", "Event", "Risk", "Server/Profile", "Operation", "Target", "Actor", "Approval ID"]]
    for e in entries:
        rows.append([
            str(e.get("created_at", ""))[:19],
            str(e.get("event", "")),
            str(e.get("risk", "")),
            f"{e.get('mcp_server', 'mongodb')}/{e.get('profile_id', 'local')}",
            str(e.get("operation", "")),
            f"{e.get('database', '')}.{e.get('collection', '')}",
            str(e.get("actor", "")),
            str(e.get("approval_id") or "-"),
        ])
    table = Table(rows, repeatRows=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("GRID", (0, 0), (-1, -1), 0.35, colors.HexColor("#cbd5e1")),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#f8fafc")]),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("PADDING", (0, 0), (-1, -1), 4),
    ]))
    story.append(table)
    doc.build(story)
    return buf.getvalue()


@router.get("/audit/export")
async def export_audit(
    format: str = "csv",
    limit: int = 100,
    mcp_server: str | None = None,
    profile_id: str | None = None,
    user_id: str | None = None,
    is_admin: bool = False,
):
    scoped_user = None if is_admin else ((user_id or "").strip() or None)
    entries = await asyncio.to_thread(
        hitl.get_audit_log,
        limit=min(200, max(1, limit)),
        mcp_server=mcp_server,
        profile_id=profile_id,
        user_id=scoped_user,
    )
    fmt = format.strip().lower()
    if fmt == "pdf":
        data = await asyncio.to_thread(_build_audit_pdf, entries)
        return Response(
            content=data,
            media_type="application/pdf",
            headers={"Content-Disposition": 'attachment; filename="chatgun-audit-report.pdf"'},
        )
    data = await asyncio.to_thread(_build_audit_csv, entries)
    return Response(
        content=data,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="chatgun-audit-report.csv"'},
    )


@router.post("/approvals/bulk-reject")
async def bulk_reject(body: BulkRejectRequest):
    if not body.approval_ids:
        raise HTTPException(400, "approval_ids cannot be empty.")
    allowed_ids = []
    skipped = []
    for raw_id in body.approval_ids:
        aid = str(raw_id).strip()
        rec = await asyncio.to_thread(hitl.get_approval, aid)
        if not rec:
            skipped.append({"approval_id": aid, "reason": "Not found"})
            continue
        if not body.is_admin and body.user_id and (rec.get("user_id") or "") != body.user_id:
            skipped.append({"approval_id": aid, "reason": "Forbidden"})
            continue
        allowed_ids.append(aid)
    res = await asyncio.to_thread(
        hitl.bulk_reject_approvals,
        allowed_ids,
        decided_by=f"ui:{body.user_id}",
        note=body.note,
    )
    res["skipped"] = [*skipped, *(res.get("skipped") or [])]
    return res


@router.post("/approvals/{approval_id}/approve")
async def approve_and_execute(approval_id: str, body: ApproveRequest):
    if not body.confirm:
        raise HTTPException(400, "Explicit confirm=true is required to approve a write.")

    record = _ensure_approval_access(
        await asyncio.to_thread(hitl.get_approval, approval_id),
        body.user_id,
        body.is_admin,
    )
    if record["risk"] == "CRITICAL" and body.confirm_id.strip() != approval_id:
        raise HTTPException(
            400,
            f"CRITICAL operation requires confirm_id='{approval_id}' to match the approval ID.",
        )

    try:
        await asyncio.to_thread(
            hitl.decide_approval,
            approval_id,
            "approved",
            decided_by=f"ui:{body.user_id}",
            note=body.note,
        )
    except ValueError as exc:
        raise HTTPException(409, str(exc))

    return await _execute_approved(approval_id)


@router.post("/approvals/{approval_id}/retry")
async def retry_approved_write(approval_id: str, body: ApproveRequest):
    if not body.confirm:
        raise HTTPException(400, "Explicit confirm=true is required to retry an approved write.")

    record = _ensure_approval_access(
        await asyncio.to_thread(hitl.get_approval, approval_id),
        body.user_id,
        body.is_admin,
    )
    if record["status"] != "approved":
        raise HTTPException(
            409,
            f"Only unclaimed 'approved' records can be retried (current status: {record['status']}).",
        )
    if record["risk"] == "CRITICAL" and body.confirm_id.strip() != approval_id:
        raise HTTPException(
            400,
            f"CRITICAL operation requires confirm_id='{approval_id}' to match the approval ID.",
        )

    return await _execute_approved(approval_id)


@router.post("/approvals/{approval_id}/reject")
async def reject_write(approval_id: str, body: RejectRequest):
    _ensure_approval_access(
        await asyncio.to_thread(hitl.get_approval, approval_id),
        body.user_id,
        body.is_admin,
    )
    try:
        return await call_tool(
            "reject_pending_write",
            {
                "approval_id": approval_id,
                "note": body.note,
                "decided_by": f"ui:{body.user_id}",
            },
            server="mongodb",
        )
    except RuntimeError as exc:
        raise HTTPException(409, str(exc))


@router.get("/approvals/{approval_id}/diff")
async def get_approval_diff(approval_id: str, user_id: str = "", is_admin: bool = False):
    _ensure_approval_access(
        await asyncio.to_thread(hitl.get_approval, approval_id),
        user_id,
        is_admin,
    )
    snap = await asyncio.to_thread(hitl.get_rollback_snapshot, approval_id, include_bson=False)
    if not snap:
        raise HTTPException(404, f"No snapshot found for approval '{approval_id}'.")
    return snap


@router.post("/approvals/{approval_id}/rollback")
async def rollback_write(approval_id: str, body: RollbackRequest):
    if not body.confirm:
        raise HTTPException(400, "Explicit confirm=true is required to rollback a write.")
    record = _ensure_approval_access(
        await asyncio.to_thread(hitl.get_approval, approval_id),
        body.user_id,
        body.is_admin,
    )
    srv = (record.get("mcp_server") or "mongodb").lower()
    rollback_map = {
        "mongodb": "rollback_approved_write",
        "sql": "rollback_approved_sql_write",
    }
    tool_name = rollback_map.get(srv)
    if not tool_name:
        raise HTTPException(400, f"Rollback is not supported for MCP server '{srv}'.")
    try:
        return await call_tool(
            tool_name,
            {"approval_id": approval_id, "decided_by": f"ui:{body.user_id}"},
            server=srv,
        )
    except Exception as exc:
        raise HTTPException(409, str(exc))


@router.get("/policies")
async def get_policies(mcp_server: str | None = None):
    policies = await asyncio.to_thread(hitl.list_tool_policies, mcp_server)
    return {"count": len(policies), "policies": policies}


@router.post("/policies")
async def upsert_policy(body: PolicyRequest):
    if not body.is_admin:
        raise HTTPException(403, "Only administrators can modify Action Firewall policies.")
    try:
        policy = await asyncio.to_thread(
            hitl.set_tool_policy,
            mcp_server=body.mcp_server,
            tool_name=body.tool_name,
            profile_id=body.profile_id,
            mode=body.mode,
            updated_by=f"ui:{body.user_id}",
        )
        return {"policy": policy}
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.delete("/policies/{policy_id}")
async def remove_policy(policy_id: int, is_admin: bool = False):
    if not is_admin:
        raise HTTPException(403, "Only administrators can delete Action Firewall policies.")
    try:
        return await asyncio.to_thread(hitl.delete_tool_policy, policy_id)
    except ValueError as exc:
        raise HTTPException(404, str(exc))


@router.post("/profiles/test")
async def test_profile(body: ProfileTestRequest):
    try:
        if body.profile_id != "local" and body.uri:
            await call_tool(
                "register_connection_profile",
                {
                    "profile_id": body.profile_id,
                    "uri": body.uri,
                    "default_db": body.default_db,
                    "label": body.label,
                    "env": body.env,
                    "policy": body.policy,
                    "allow_system_db_writes": body.allow_system_db_writes,
                    "max_query_limit": body.max_query_limit,
                },
                server="mongodb",
            )
        return await call_tool(
            "test_connection_profile",
            {"profile_id": body.profile_id},
            server="mongodb",
        )
    except Exception as exc:
        logger.warning("MongoDB profile test failed", extra={"profile_id": body.profile_id})
        raise HTTPException(400, f"Could not test profile '{body.profile_id}': {exc}")


@router.delete("/profiles/{profile_id}")
async def remove_profile(profile_id: str):
    try:
        return await call_tool(
            "remove_connection_profile",
            {"profile_id": profile_id},
            server="mongodb",
        )
    except Exception as exc:
        raise HTTPException(400, str(exc))
