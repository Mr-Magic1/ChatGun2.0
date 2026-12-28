"""Human-in-the-Loop MongoDB approval endpoints proxied by the Express gateway.

Only explicit human actions (clicking Approve/Reject in the UI or running
`approve_cli.py`) hit these routes. The LLM never has access to them.
"""
import asyncio
import importlib.util
from functools import lru_cache
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.logging_utils import get_logger
from app.mcp_client import call_tool

router = APIRouter(prefix="/db")
logger = get_logger("api.mongodb")

HITL_MODULE_PATH = Path(__file__).resolve().parents[3] / "mongodb-mcp-server" / "hitl.py"


@lru_cache(maxsize=1)
def _load_hitl():
    spec = importlib.util.spec_from_file_location("mongodb_mcp_hitl", HITL_MODULE_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class ApproveRequest(BaseModel):
    confirm: bool = False
    confirm_id: str = ""
    user_id: str = "ui-user"
    note: str = ""


class RejectRequest(BaseModel):
    user_id: str = "ui-user"
    note: str = ""


async def _execute_approved(approval_id: str, hitl):
    try:
        return await call_tool(
            "execute_approved_write", {"approval_id": approval_id}, server="mongodb"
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
async def list_approvals(status: str = "pending", limit: int = 50):
    return await call_tool(
        "list_pending_approvals", {"status": status, "limit": limit}, server="mongodb"
    )


@router.get("/audit")
async def audit_log(limit: int = 25):
    return await call_tool("get_audit_log", {"limit": limit}, server="mongodb")


@router.post("/approvals/{approval_id}/approve")
async def approve_and_execute(approval_id: str, body: ApproveRequest):
    if not body.confirm:
        raise HTTPException(400, "Explicit confirm=true is required to approve a write.")

    hitl = _load_hitl()
    record = await asyncio.to_thread(hitl.get_approval, approval_id)
    if not record:
        raise HTTPException(404, f"Approval '{approval_id}' not found.")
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

    return await _execute_approved(approval_id, hitl)


@router.post("/approvals/{approval_id}/retry")
async def retry_approved_write(approval_id: str, body: ApproveRequest):
    """Safely retry executing a write that was approved but never claimed by MCP."""
    if not body.confirm:
        raise HTTPException(400, "Explicit confirm=true is required to retry an approved write.")

    hitl = _load_hitl()
    record = await asyncio.to_thread(hitl.get_approval, approval_id)
    if not record:
        raise HTTPException(404, f"Approval '{approval_id}' not found.")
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

    return await _execute_approved(approval_id, hitl)


@router.post("/approvals/{approval_id}/reject")
async def reject_write(approval_id: str, body: RejectRequest):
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
