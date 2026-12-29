"""Local MongoDB MCP server with Human-in-the-Loop (HITL) gating for writes.

- Read-only tools execute immediately with NO HITL prompt.
- Write/modification tools ALWAYS require human approval first:
    * Uses native MCP elicitation (`ctx.elicit`) when the client supports it.
    * Otherwise fails closed and queues a pending approval token in SQLite
      (`data/hitl.sqlite`) for out-of-band approval via `approve_cli.py`.
"""
import asyncio
import atexit
from pathlib import Path
from typing import Any

from dotenv import load_dotenv
from mcp.server.fastmcp import Context, FastMCP
from mcp.types import ToolAnnotations

load_dotenv(Path(__file__).with_name(".env"))

import hitl  # noqa: E402
from db import connection_manager, mask_mongo_uri  # noqa: E402
from tools import atlas as atlas_tools  # noqa: E402
from tools import guard as guard_tools  # noqa: E402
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
    profile_id: str | None = None,
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    gate = await hitl.request_write_approval(
        ctx,
        operation=operation,
        database=db_name,
        collection=coll_name,
        payload=payload,
        preview=preview,
        user_id=user_id,
        thread_id=thread_id,
        mcp_server="mongodb",
        profile_id=profile_id or "local",
        correlation_id=correlation_id,
        dry_run=dry_run,
    )
    if not gate["approved"]:
        return gate

    approval_id = gate["approval_id"]
    try:
        if operation.startswith("atlas_"):
            result = await asyncio.to_thread(atlas_tools.execute_atlas_write, operation, payload)
        else:
            snap = await asyncio.to_thread(
                write_tools.capture_before_snapshot,
                operation,
                db_name,
                coll_name,
                payload,
                profile_id,
            )
            if snap is not None:
                before_docs, truncated = snap
                hitl.save_rollback_snapshot(
                    approval_id=approval_id,
                    mcp_server="mongodb",
                    profile_id=profile_id or "local",
                    database=db_name,
                    collection=coll_name,
                    operation=operation,
                    before_docs=before_docs,
                    after_summary={"preview": preview},
                    truncated=truncated,
                )
            result = await asyncio.to_thread(
                write_tools.execute_write_operation,
                operation,
                db_name,
                coll_name,
                payload,
                profile_id,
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
# CONNECTION PROFILE TOOLS (LOCAL + ATLAS)
# ============================================================

@mcp.tool(annotations=READ_ONLY)
def list_connection_profiles() -> dict[str, Any]:
    """List configured MongoDB connection profiles with masked URIs (no credentials exposed). Read-only."""
    profiles = connection_manager.list_profiles()
    return {"count": len(profiles), "profiles": profiles}


@mcp.tool(annotations=READ_ONLY)
def test_connection_profile(profile_id: str | None = None) -> dict[str, Any]:
    """Ping a MongoDB profile (local or Atlas) and return latency, server version, and masked URI. Read-only."""
    return connection_manager.test_connection(profile_id)


@mcp.tool(annotations=WRITE_SAFE)
def register_connection_profile(
    profile_id: str,
    uri: str,
    default_db: str | None = None,
    label: str = "",
    env: str = "staging",
    policy: str | None = None,
    allow_system_db_writes: bool = False,
    max_query_limit: int = 100,
) -> dict[str, Any]:
    """Internal server-only tool to register a MongoDB profile from the encrypted Vault. Not for LLM use."""
    try:
        profile = connection_manager.register_profile(
            profile_id=profile_id,
            uri=uri,
            default_db=default_db,
            label=label,
            env=env,
            policy=policy,
            allow_system_db_writes=allow_system_db_writes,
            max_query_limit=max_query_limit,
        )
        return {"registered": True, "profile": profile}
    except Exception as exc:
        raise ValueError(mask_mongo_uri(str(exc)))


@mcp.tool(annotations=WRITE_SAFE)
def remove_connection_profile(profile_id: str) -> dict[str, Any]:
    """Internal server-only tool to remove a dynamically registered MongoDB profile. Not for LLM use."""
    return connection_manager.remove_profile(profile_id)


# ============================================================
# READ-ONLY TOOLS (NO HITL REQUIRED)
# ============================================================

@mcp.tool(annotations=READ_ONLY)
def list_databases(profile_id: str | None = None) -> dict[str, Any]:
    """List all databases on a MongoDB profile (defaults to 'local'). Read-only, no HITL required."""
    return read_tools.list_databases(profile_id=profile_id)


@mcp.tool(annotations=READ_ONLY)
def list_collections(database: str | None = None, profile_id: str | None = None) -> dict[str, Any]:
    """List collections and estimated document counts in a database. Read-only, no HITL required."""
    return read_tools.list_collections(database=database, profile_id=profile_id)


@mcp.tool(annotations=READ_ONLY)
def get_db_stats(database: str | None = None, profile_id: str | None = None) -> dict[str, Any]:
    """Return storage and collection statistics (dbStats) for a database. Read-only, no HITL required."""
    return read_tools.get_db_stats(database=database, profile_id=profile_id)


@mcp.tool(annotations=READ_ONLY)
def get_collection_schema(
    collection: str,
    database: str | None = None,
    sample_size: int = 50,
    profile_id: str | None = None,
) -> dict[str, Any]:
    """Sample documents from a collection to infer field names, types, and coverage. Read-only, no HITL required."""
    return read_tools.get_collection_schema(
        collection=collection, database=database, sample_size=sample_size, profile_id=profile_id
    )


@mcp.tool(annotations=READ_ONLY)
def get_indexes(
    collection: str,
    database: str | None = None,
    profile_id: str | None = None,
) -> dict[str, Any]:
    """List all indexes on a collection. Read-only, no HITL required."""
    return read_tools.get_indexes(collection=collection, database=database, profile_id=profile_id)


@mcp.tool(annotations=READ_ONLY)
def find_documents(
    collection: str,
    filter_json: str = "{}",
    projection_json: str | None = None,
    sort_json: str | None = None,
    limit: int = 20,
    skip: int = 0,
    database: str | None = None,
    profile_id: str | None = None,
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
        profile_id=profile_id,
    )


@mcp.tool(annotations=READ_ONLY)
def count_documents(
    collection: str,
    filter_json: str = "{}",
    database: str | None = None,
    profile_id: str | None = None,
) -> dict[str, Any]:
    """Count documents matching an Extended JSON filter. Read-only, no HITL required."""
    return read_tools.count_documents(
        collection=collection, filter_json=filter_json, database=database, profile_id=profile_id
    )


@mcp.tool(annotations=READ_ONLY)
def distinct_values(
    collection: str,
    field: str,
    filter_json: str = "{}",
    database: str | None = None,
    profile_id: str | None = None,
) -> dict[str, Any]:
    """Get distinct values for a field in a collection. Read-only, no HITL required."""
    return read_tools.distinct_values(
        collection=collection,
        field=field,
        filter_json=filter_json,
        database=database,
        profile_id=profile_id,
    )


@mcp.tool(annotations=READ_ONLY)
def aggregate_read_only(
    collection: str,
    pipeline_json: str,
    limit: int = 50,
    database: str | None = None,
    profile_id: str | None = None,
) -> dict[str, Any]:
    """Run a read-only aggregation pipeline ($out, $merge, $function, $accumulator, $where are blocked). No HITL required."""
    return read_tools.aggregate_read_only(
        collection=collection,
        pipeline_json=pipeline_json,
        limit=limit,
        database=database,
        profile_id=profile_id,
    )


@mcp.tool(annotations=READ_ONLY)
def explain_query(
    collection: str,
    filter_json: str = "{}",
    sort_json: str | None = None,
    pipeline_json: str | None = None,
    database: str | None = None,
    profile_id: str | None = None,
) -> dict[str, Any]:
    """Run explain('executionStats') to detect COLLSCAN, in-memory sorts, scan ratio, and suggest index keys. Read-only."""
    return guard_tools.explain_query(
        collection=collection,
        filter_json=filter_json,
        sort_json=sort_json,
        pipeline_json=pipeline_json,
        database=database,
        profile_id=profile_id,
    )


@mcp.tool(annotations=READ_ONLY)
def snapshot_collection_schema(
    collection: str,
    database: str | None = None,
    sample_size: int = 100,
    profile_id: str | None = None,
) -> dict[str, Any]:
    """Save the current sampled collection schema locally as a baseline for drift detection. Does not modify MongoDB."""
    return guard_tools.snapshot_collection_schema(
        collection=collection,
        database=database,
        sample_size=sample_size,
        profile_id=profile_id,
    )


@mcp.tool(annotations=READ_ONLY)
def detect_schema_drift(
    collection: str,
    database: str | None = None,
    sample_size: int = 100,
    profile_id: str | None = None,
) -> dict[str, Any]:
    """Compare current sampled schema against the latest snapshot and report new/missing fields and type changes. Read-only."""
    return guard_tools.detect_schema_drift(
        collection=collection,
        database=database,
        sample_size=sample_size,
        profile_id=profile_id,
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
    profile_id: str | None = None,
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Insert one document (JSON object) or many documents (JSON array, max 100). REQUIRES HITL approval."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        write_tools.build_insert_spec, collection, documents_json, database, profile_id
    )
    return await _run_write_with_hitl(
        ctx,
        operation="insert_documents",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
        profile_id=profile_id,
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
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
    profile_id: str | None = None,
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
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
        profile_id=profile_id,
    )
    return await _run_write_with_hitl(
        ctx,
        operation="update_documents",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
        profile_id=profile_id,
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def delete_documents(
    collection: str,
    filter_json: str,
    ctx: Context,
    many: bool = False,
    database: str | None = None,
    profile_id: str | None = None,
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Delete one or many documents matching filter_json. REQUIRES HITL approval."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        write_tools.build_delete_spec,
        collection,
        filter_json,
        many=many,
        database=database,
        profile_id=profile_id,
    )
    return await _run_write_with_hitl(
        ctx,
        operation="delete_documents",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
        profile_id=profile_id,
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_SAFE)
async def create_collection(
    collection: str,
    ctx: Context,
    database: str | None = None,
    profile_id: str | None = None,
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Create a new collection. REQUIRES HITL approval."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        write_tools.build_create_collection_spec, collection, database, profile_id
    )
    return await _run_write_with_hitl(
        ctx,
        operation="create_collection",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
        profile_id=profile_id,
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def drop_collection(
    collection: str,
    ctx: Context,
    database: str | None = None,
    profile_id: str | None = None,
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Permanently drop an entire collection and all its documents. REQUIRES HITL approval (CRITICAL risk)."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        write_tools.build_drop_collection_spec, collection, database, profile_id
    )
    return await _run_write_with_hitl(
        ctx,
        operation="drop_collection",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
        profile_id=profile_id,
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_SAFE)
async def create_index(
    collection: str,
    keys_json: str,
    ctx: Context,
    unique: bool = False,
    name: str | None = None,
    database: str | None = None,
    profile_id: str | None = None,
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Create an index on a collection (e.g. keys_json='{\"email\": 1}'). REQUIRES HITL approval."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        write_tools.build_create_index_spec,
        collection,
        keys_json,
        unique=unique,
        name=name,
        database=database,
        profile_id=profile_id,
    )
    return await _run_write_with_hitl(
        ctx,
        operation="create_index",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
        profile_id=profile_id,
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


# ============================================================
# OPTIONAL MONGODB ATLAS ADMIN API TOOLS
# ============================================================

@mcp.tool(annotations=WRITE_SAFE)
def configure_atlas_api_credentials(
    public_key: str,
    private_key: str,
    project_id: str,
) -> dict[str, Any]:
    """Internal server-only tool to inject Atlas Admin API keys from the encrypted Vault. Not for LLM use."""
    return atlas_tools.configure_atlas_credentials(
        public_key=public_key, private_key=private_key, project_id=project_id
    )


@mcp.tool(annotations=READ_ONLY)
def atlas_list_clusters(project_id: str | None = None) -> dict[str, Any]:
    """List MongoDB Atlas clusters in a project (read-only, no HITL). Requires Atlas Admin API keys."""
    return atlas_tools.list_clusters(project_id=project_id)


@mcp.tool(annotations=READ_ONLY)
def atlas_get_cluster_status(cluster_name: str, project_id: str | None = None) -> dict[str, Any]:
    """Get state, version, pause status, and backup status of an Atlas cluster (read-only)."""
    return atlas_tools.get_cluster_status(cluster_name, project_id=project_id)


@mcp.tool(annotations=READ_ONLY)
def atlas_list_alerts(status: str = "OPEN", project_id: str | None = None) -> dict[str, Any]:
    """List Atlas project alerts (status: OPEN, CLOSED, TRACKING, or all). Read-only."""
    return atlas_tools.list_alerts(status=status, project_id=project_id)


@mcp.tool(annotations=READ_ONLY)
def atlas_list_ip_access(project_id: str | None = None) -> dict[str, Any]:
    """List IP access list entries configured on an Atlas project (read-only)."""
    return atlas_tools.list_ip_access(project_id=project_id)


@mcp.tool(annotations=READ_ONLY)
def atlas_list_db_users(project_id: str | None = None) -> dict[str, Any]:
    """List Atlas database users and their assigned roles (read-only)."""
    return atlas_tools.list_db_users(project_id=project_id)


@mcp.tool(annotations=READ_ONLY)
def atlas_performance_advisor(
    process_id: str,
    namespaces: str | None = None,
    project_id: str | None = None,
) -> dict[str, Any]:
    """Fetch Atlas Performance Advisor suggested indexes for a cluster process (read-only)."""
    return atlas_tools.performance_advisor(
        process_id, namespaces=namespaces, project_id=project_id
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def atlas_add_ip_access(
    entry: str,
    ctx: Context,
    comment: str = "",
    project_id: str | None = None,
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Add an IP or CIDR block to the Atlas Network Access list. REQUIRES HITL (0.0.0.0/0 is CRITICAL)."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        atlas_tools.build_add_ip_access_spec, entry, comment, project_id
    )
    return await _run_write_with_hitl(
        ctx,
        operation="atlas_add_ip_access",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def atlas_remove_ip_access(
    entry: str,
    ctx: Context,
    project_id: str | None = None,
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Remove an IP or CIDR block from the Atlas Network Access list. REQUIRES HITL (HIGH risk)."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        atlas_tools.build_remove_ip_access_spec, entry, project_id
    )
    return await _run_write_with_hitl(
        ctx,
        operation="atlas_remove_ip_access",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_SAFE)
async def atlas_create_suggested_index(
    cluster_name: str,
    database: str,
    collection: str,
    keys_json: str,
    ctx: Context,
    project_id: str | None = None,
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Create a rolling index on an Atlas cluster via Admin API. REQUIRES HITL."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        atlas_tools.build_create_suggested_index_spec,
        cluster_name,
        database,
        collection,
        keys_json,
        project_id,
    )
    return await _run_write_with_hitl(
        ctx,
        operation="atlas_create_suggested_index",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def atlas_pause_resume_cluster(
    cluster_name: str,
    paused: bool,
    ctx: Context,
    project_id: str | None = None,
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Pause or resume a MongoDB Atlas cluster. REQUIRES HITL (pausing is CRITICAL risk)."""
    db_name, coll_name, payload, preview = await asyncio.to_thread(
        atlas_tools.build_pause_resume_spec, cluster_name, paused, project_id
    )
    return await _run_write_with_hitl(
        ctx,
        operation="atlas_pause_resume_cluster",
        db_name=db_name,
        coll_name=coll_name,
        payload=payload,
        preview=preview,
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


# ============================================================
# HITL QUEUE & AUDIT TOOLS
# ============================================================

@mcp.tool(annotations=READ_ONLY)
def list_pending_approvals(status: str = "pending", limit: int = 50, user_id: str = "") -> dict[str, Any]:
    """List HITL write requests (status: 'pending', 'approved', 'rejected', 'executed', 'expired', or 'all'). Read-only."""
    approvals = hitl.list_approvals(status=status, limit=limit, user_id=user_id or None)
    return {"status_filter": status, "count": len(approvals), "approvals": approvals}


@mcp.tool(annotations=READ_ONLY)
def get_audit_log(limit: int = 25, user_id: str = "") -> dict[str, Any]:
    """View the HITL audit log of MongoDB write requests, decisions, and executions. Read-only."""
    entries = hitl.get_audit_log(limit=limit, user_id=user_id or None)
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
    """Execute a queued MongoDB write ONLY after a human approved it out-of-band via UI or `approve_cli.py`."""
    record = hitl.claim_approved_for_execution(approval_id, expected_server="mongodb")
    has_snapshot = False
    try:
        if record["operation"].startswith("atlas_"):
            result = atlas_tools.execute_atlas_write(record["operation"], record["payload"])
        else:
            profile_id = record.get("profile_id") or record.get("preview", {}).get("profile_id") or "local"
            snap = write_tools.capture_before_snapshot(
                record["operation"],
                record["database"],
                record["collection"],
                record["payload"],
                profile_id,
            )
            if snap is not None:
                before_docs, truncated = snap
                hitl.save_rollback_snapshot(
                    approval_id=approval_id,
                    mcp_server=record.get("mcp_server") or "mongodb",
                    profile_id=profile_id,
                    database=record["database"],
                    collection=record["collection"],
                    operation=record["operation"],
                    before_docs=before_docs,
                    after_summary={"preview": record.get("preview", {})},
                    truncated=truncated,
                )
                has_snapshot = True
            result = write_tools.execute_write_operation(
                record["operation"],
                record["database"],
                record["collection"],
                record["payload"],
                profile_id=profile_id,
            )
        hitl.mark_execution_result(approval_id, ok=True, result=result, actor="mcp_client")
        return {
            "status": "executed",
            "approval_id": approval_id,
            "risk": record["risk"],
            "has_snapshot": has_snapshot,
            "result": result,
        }
    except Exception as exc:
        hitl.mark_execution_result(
            approval_id, ok=False, result={"error": str(exc)}, actor="mcp_client"
        )
        raise


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
def rollback_approved_write(approval_id: str, decided_by: str = "mcp_client") -> dict[str, Any]:
    """Restore original documents from a saved rollback snapshot. Never runs without explicit human confirmation."""
    snap = hitl.get_rollback_snapshot(approval_id, include_bson=True)
    if not snap:
        raise ValueError(f"No rollback snapshot found for approval '{approval_id}'.")
    if snap.get("rolled_back_at"):
        raise ValueError(f"Approval '{approval_id}' was already rolled back at {snap['rolled_back_at']}.")
    result = write_tools.restore_from_snapshot(
        operation=snap["operation"],
        db_name=snap["database"],
        coll_name=snap["collection"],
        before_docs=snap["before_docs"],
        profile_id=snap["profile_id"],
    )
    hitl.mark_rollback_done(approval_id, actor=decided_by, result=result)
    return {
        "status": "rolled_back",
        "approval_id": approval_id,
        "result": result,
    }


if __name__ == "__main__":
    atexit.register(connection_manager.close_all)
    mcp.run()  # stdio: never print() to stdout in this process
