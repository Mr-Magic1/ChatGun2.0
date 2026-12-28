"""Local MongoDB MCP server with Human-in-the-Loop (HITL) gating for writes.

- Read-only tools execute immediately with NO HITL prompt.
- Write/modification tools ALWAYS require human approval first:
    * Uses native MCP elicitation (`ctx.elicit`) when the client supports it.
    * Otherwise fails closed and queues a pending approval token in SQLite
      (`data/hitl.sqlite`) for out-of-band approval via `approve_cli.py`.
"""
import asyncio
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from mcp.server.fastmcp import Context, FastMCP
from mcp.types import ToolAnnotations

load_dotenv(Path(__file__).with_name(".env"))

import hitl  # noqa: E402
from tools import read as read_tools  # noqa: E402
from tools import write as write_tools  # noqa: E402

mcp = FastMCP("local-mongodb")

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)
WRITE_SAFE = ToolAnnotations(readOnlyHint=False, destructiveHint=False, openWorldHint=False)
WRITE_DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, openWorldHint=False)


async def _run_write_with_hitl(
    ctx: Context,
    *,
    operation: str,
    db_name: str,
    coll_name: str,
    payload: dict[str, Any],
    preview: dict[str, Any],
) -> dict[str, Any]:
    gate = await hitl.request_write_approval(
        ctx,
        operation=operation,
        database=db_name,
        collection=coll_name,
        payload=payload,
        preview=preview,
    )
    if not gate["approved"]:
        return gate

    approval_id = gate["approval_id"]
    try:
        result = await asyncio.to_thread(
            write_tools.execute_write_operation, operation, db_name, coll_name, payload
        )
        hitl.mark_execution_result(approval_id, ok=True, result=result, actor=gate["via"])
        return {
            "status": "executed",
            "approved_via": gate["via"],
            "approval_id": approval_id,
            "risk": gate["risk"],
            "result": result,
        }
    except Exception as exc:
        hitl.mark_execution_result(
            approval_id, ok=False, result={"error": str(exc)}, actor=gate["via"]
        )
        raise


# ============================================================
# READ-ONLY TOOLS (NO HITL REQUIRED)
# ============================================================

@mcp.tool(annotations=READ_ONLY)
def list_databases() -> dict[str, Any]:
    """List all databases on the local MongoDB instance. Read-only, no HITL required."""
    return read_tools.list_databases()


@mcp.tool(annotations=READ_ONLY)
def list_collections(database: str | None = None) -> dict[str, Any]:
    """List collections and estimated document counts in a database. Read-only, no HITL required."""
    return read_tools.list_collections(database=database)


@mcp.tool(annotations=READ_ONLY)
def get_db_stats(database: str | None = None) -> dict[str, Any]:
    """Return storage and collection statistics (dbStats) for a database. Read-only, no HITL required."""
    return read_tools.get_db_stats(database=database)


@mcp.tool(annotations=READ_ONLY)
def get_collection_schema(
    collection: str,
    database: str | None = None,
    sample_size: int = 50,
) -> dict[str, Any]:
    """Sample documents from a collection to infer field names, types, and coverage. Read-only, no HITL required."""
    return read_tools.get_collection_schema(
        collection=collection, database=database, sample_size=sample_size
    )


@mcp.tool(annotations=READ_ONLY)
def get_indexes(collection: str, database: str | None = None) -> dict[str, Any]:
    """List all indexes on a collection. Read-only, no HITL required."""
    return read_tools.get_indexes(collection=collection, database=database)


@mcp.tool(annotations=READ_ONLY)
def find_documents(
    collection: str,
    filter_json: str = "{}",
    projection_json: str | None = None,
    sort_json: str | None = None,
    limit: int = 20,
    skip: int = 0,
    database: str | None = None,
) -> dict[str, Any]:
    """Query documents in a collection using Extended JSON filters/projection/sort. Read-only, no HITL required."""
    return read_tools.find_documents(
        collection=collection,
        filter_json=filter_json,
        projection_json=projection_json,
        sort_json=sort_json,
        limit=limit,
        skip=skip,
        database=database,
    )


@mcp.tool(annotations=READ_ONLY)
def count_documents(
    collection: str,
    filter_json: str = "{}",
    database: str | None = None,
) -> dict[str, Any]:
    """Count documents matching an Extended JSON filter. Read-only, no HITL required."""
    return read_tools.count_documents(
        collection=collection, filter_json=filter_json, database=database
    )


@mcp.tool(annotations=READ_ONLY)
def distinct_values(
    collection: str,
    field: str,
    filter_json: str = "{}",
    database: str | None = None,
) -> dict[str, Any]:
    """Get distinct values for a field in a collection. Read-only, no HITL required."""
    return read_tools.distinct_values(
        collection=collection, field=field, filter_json=filter_json, database=database
    )


@mcp.tool(annotations=READ_ONLY)
def aggregate_read_only(
    collection: str,
    pipeline_json: str,
    limit: int = 50,
    database: str | None = None,
) -> dict[str, Any]:
    """Run a read-only aggregation pipeline ($out, $merge, $function, $accumulator, $where are blocked). No HITL required."""
    return read_tools.aggregate_read_only(
        collection=collection, pipeline_json=pipeline_json, limit=limit, database=database
    )


# ============================================================
# WRITE / MODIFICATION TOOLS (HITL STRICTLY REQUIRED)
# ============================================================

@mcp.tool(annotations=WRITE_SAFE)
async def insert_documents(
    collection: str,
    documents_json: str,
    ctx: Context,
    database: str | None = None,
) -> dict[str, Any]:
    """Insert one document (JSON object) or many documents (JSON array, max 100). REQUIRES HITL approval."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        write_tools.build_insert_spec, collection, documents_json, database
    )
    return await _run_write_with_hitl(
        ctx,
        operation="insert_documents",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def update_documents(
    collection: str,
    filter_json: str,
    update_json: str,
    ctx: Context,
    many: bool = False,
    upsert: bool = False,
    database: str | None = None,
) -> dict[str, Any]:
    """Update one or many documents matching filter_json using MongoDB update operators. REQUIRES HITL approval."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        write_tools.build_update_spec,
        collection,
        filter_json,
        update_json,
        many=many,
        upsert=upsert,
        database=database,
    )
    return await _run_write_with_hitl(
        ctx,
        operation="update_documents",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def delete_documents(
    collection: str,
    filter_json: str,
    ctx: Context,
    many: bool = False,
    database: str | None = None,
) -> dict[str, Any]:
    """Delete one or many documents matching filter_json. REQUIRES HITL approval."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        write_tools.build_delete_spec,
        collection,
        filter_json,
        many=many,
        database=database,
    )
    return await _run_write_with_hitl(
        ctx,
        operation="delete_documents",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
    )


@mcp.tool(annotations=WRITE_SAFE)
async def create_collection(
    collection: str,
    ctx: Context,
    database: str | None = None,
) -> dict[str, Any]:
    """Create a new collection. REQUIRES HITL approval."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        write_tools.build_create_collection_spec, collection, database
    )
    return await _run_write_with_hitl(
        ctx,
        operation="create_collection",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def drop_collection(
    collection: str,
    ctx: Context,
    database: str | None = None,
) -> dict[str, Any]:
    """Permanently drop an entire collection and all its documents. REQUIRES HITL approval (CRITICAL risk)."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        write_tools.build_drop_collection_spec, collection, database
    )
    return await _run_write_with_hitl(
        ctx,
        operation="drop_collection",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
    )


@mcp.tool(annotations=WRITE_SAFE)
async def create_index(
    collection: str,
    keys_json: str,
    ctx: Context,
    unique: bool = False,
    name: str | None = None,
    database: str | None = None,
) -> dict[str, Any]:
    """Create an index on a collection (e.g. keys_json='{\"email\": 1}'). REQUIRES HITL approval."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        write_tools.build_create_index_spec,
        collection,
        keys_json,
        unique=unique,
        name=name,
        database=database,
    )
    return await _run_write_with_hitl(
        ctx,
        operation="create_index",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
    )


# ============================================================
# HITL QUEUE & AUDIT TOOLS
# ============================================================

@mcp.tool(annotations=READ_ONLY)
def list_pending_approvals(status: str = "pending", limit: int = 50) -> dict[str, Any]:
    """List HITL write requests (status: 'pending', 'approved', 'rejected', 'executed', 'expired', or 'all'). Read-only."""
    approvals = hitl.list_approvals(status=status, limit=limit)
    return {"status_filter": status, "count": len(approvals), "approvals": approvals}


@mcp.tool(annotations=READ_ONLY)
def get_audit_log(limit: int = 25) -> dict[str, Any]:
    """View the HITL audit log of MongoDB write requests, decisions, and executions. Read-only."""
    entries = hitl.get_audit_log(limit=limit)
    return {"count": len(entries), "entries": entries}


@mcp.tool(annotations=WRITE_SAFE)
def reject_pending_write(
    approval_id: str,
    note: str = "",
    decided_by: str = "mcp_client",
) -> dict[str, Any]:
    """Cancel/reject a pending MongoDB write request. Never modifies MongoDB."""
    actor = (decided_by or "mcp_client").strip()[:100] or "mcp_client"
    record = hitl.decide_approval(approval_id, "rejected", decided_by=actor, note=note)
    return {"status": "rejected", "approval": record}


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
def execute_approved_write(approval_id: str) -> dict[str, Any]:
    """Execute a queued MongoDB write ONLY after a human approved it out-of-band via `approve_cli.py`."""
    record = hitl.claim_approved_for_execution(approval_id)
    try:
        result = write_tools.execute_write_operation(
            record["operation"], record["database"], record["collection"], record["payload"]
        )
        hitl.mark_execution_result(approval_id, ok=True, result=result, actor="mcp_client")
        return {
            "status": "executed",
            "approval_id": approval_id,
            "risk": record["risk"],
            "result": result,
        }
    except Exception as exc:
        hitl.mark_execution_result(
            approval_id, ok=False, result={"error": str(exc)}, actor="mcp_client"
        )
        raise


if __name__ == "__main__":
    mcp.run()  # stdio: never print() to stdout in this process
