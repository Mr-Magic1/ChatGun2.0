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

from app.mcp_client import call_tool

router = APIRouter(prefix="/db")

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

    try:
        return await call_tool(
            "execute_approved_write", {"approval_id": approval_id}, server="mongodb"
        )
    except RuntimeError as exc:
        raise HTTPException(500, str(exc))


@router.post("/approvals/{approval_id}/reject")
async def reject_write(approval_id: str, body: RejectRequest):
    try:
        return await call_tool(
            "reject_pending_write",
            {"approval_id": approval_id, "note": body.note or f"Rejected by ui:{body.user_id}"},
            server="mongodb",
        )
    except RuntimeError as exc:
        raise HTTPException(409, str(exc))
