"""DuckDB / SQLite / PostgreSQL FastMCP Server gated by the Universal Action Firewall.

- Read-only tools execute immediately (`AUTO`).
- Write/DDL tools ALWAYS go through `Backend/shared/hitl_firewall/` (`HITL`/`CRITICAL`)
  with best-effort rollback snapshots before execution.
"""
import asyncio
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

from profiles import classify_write_sql, mask_sql_uri, sql_manager  # noqa: E402
from shared import hitl_firewall as hitl  # noqa: E402

mcp = FastMCP("chatgun-sql")

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)
WRITE_DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, openWorldHint=False)


@mcp.tool(annotations=READ_ONLY)
def list_sql_profiles() -> dict[str, Any]:
    """List configured DuckDB, SQLite, and PostgreSQL profiles (credentials masked)."""
    return {"profiles": sql_manager.list_profiles()}


@mcp.tool(annotations=READ_ONLY)
def test_sql_profile(profile_id: str = "duckdb") -> dict[str, Any]:
    """Ping a SQL profile and return engine + latency ms."""
    return sql_manager.test_profile(profile_id)


@mcp.tool(annotations=READ_ONLY)
def list_sql_tables(profile_id: str = "duckdb") -> dict[str, Any]:
    """List tables in the selected SQL profile (DuckDB includes uploaded CSV/Excel tables)."""
    return sql_manager.list_tables(profile_id)


@mcp.tool(annotations=READ_ONLY)
def describe_sql_table(table_name: str, profile_id: str = "duckdb") -> dict[str, Any]:
    """Describe columns and types for a SQL table."""
    return sql_manager.describe_table(table_name, profile_id)


@mcp.tool(annotations=READ_ONLY)
def query_sql_read_only(sql: str, profile_id: str = "duckdb", limit: int = 100) -> dict[str, Any]:
    """Run a single read-only SELECT/WITH/DESCRIBE/SUMMARIZE query."""
    return sql_manager.execute_read(profile_id, sql, limit=limit)


@mcp.tool(annotations=READ_ONLY)
def query_data_file(file_path: str, sql: str = "SELECT * FROM data LIMIT 50", limit: int = 100) -> dict[str, Any]:
    """Run read-only DuckDB SQL directly against a CSV, TSV, Parquet, or Excel file (alias: `data`)."""
    return sql_manager.query_data_file(file_path, sql, limit=limit)


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def execute_sql_write(
    sql: str,
    ctx: Context,
    profile_id: str = "duckdb",
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Execute a SQL INSERT/UPDATE/DELETE/DDL statement (requires HITL approval via Action Firewall)."""
    op, table_name = classify_write_sql(sql)
    risk = "CRITICAL" if op in {"sql_drop", "sql_truncate", "sql_delete_all", "sql_update_all"} else "HIGH"
    gate = await hitl.request_write_approval(
        ctx,
        operation=op,
        database=profile_id,
        collection=table_name,
        payload={"sql": sql, "profile_id": profile_id, "table": table_name},
        preview={"risk": risk, "sql": sql[:500], "profile_id": profile_id, "table": table_name},
        user_id=user_id,
        thread_id=thread_id,
        mcp_server="sql",
        profile_id=profile_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )
    if not gate["approved"]:
        return gate

    approval_id = gate["approval_id"]
    snap = await asyncio.to_thread(sql_manager.capture_before_snapshot, profile_id, sql)
    if snap is not None:
        before_docs, truncated, snap_table = snap
        hitl.save_rollback_snapshot(
            approval_id=approval_id,
            mcp_server="sql",
            profile_id=profile_id,
            database=profile_id,
            collection=snap_table,
            operation=op,
            before_docs=before_docs,
            after_summary={"sql": sql[:300]},
            truncated=truncated,
        )
    try:
        res = await asyncio.to_thread(sql_manager.execute_write, profile_id, sql)
        hitl.mark_execution_result(approval_id, ok=True, result=res)
        return {"status": "executed", "approval_id": approval_id, "has_snapshot": snap is not None, "result": res}
    except Exception as exc:
        err = mask_sql_uri(str(exc))
        hitl.mark_execution_result(approval_id, ok=False, result={"error": err})
        raise RuntimeError(err) from exc


# --- Internal-only tools (blocked from LLM) ---

@mcp.tool(annotations=READ_ONLY)
def register_sql_profile(profile_id: str, engine: str, uri: str, label: str = "") -> dict[str, Any]:
    """INTERNAL ONLY: register a SQLite or PostgreSQL connection profile resolved from Vault."""
    return {"registered": True, "profile": sql_manager.register_profile(profile_id=profile_id, engine=engine, uri=uri, label=label)}


@mcp.tool(annotations=READ_ONLY)
def remove_sql_profile(profile_id: str) -> dict[str, Any]:
    """INTERNAL ONLY: remove a custom SQL connection profile."""
    sql_manager.remove_profile(profile_id)
    return {"removed": True, "profile_id": profile_id}


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def execute_approved_sql_write(approval_id: str) -> dict[str, Any]:
    """INTERNAL ONLY: execute an already-approved SQL write from hitl.sqlite."""
    record = hitl.claim_approved_for_execution(approval_id, expected_server="sql")
    payload = record["payload"]
    profile_id = payload.get("profile_id") or record.get("profile_id") or "duckdb"
    sql = payload["sql"]

    snap = await asyncio.to_thread(sql_manager.capture_before_snapshot, profile_id, sql)
    if snap is not None:
        before_docs, truncated, snap_table = snap
        hitl.save_rollback_snapshot(
            approval_id=approval_id,
            mcp_server="sql",
            profile_id=profile_id,
            database=profile_id,
            collection=snap_table,
            operation=record["operation"],
            before_docs=before_docs,
            after_summary={"sql": sql[:300]},
            truncated=truncated,
        )
    try:
        result = await asyncio.to_thread(sql_manager.execute_write, profile_id, sql)
        hitl.mark_execution_result(approval_id, ok=True, result=result)
        return {"status": "executed", "approval_id": approval_id, "has_snapshot": snap is not None, "result": result}
    except Exception as exc:
        err = mask_sql_uri(str(exc))
        hitl.mark_execution_result(approval_id, ok=False, result={"error": err})
        raise RuntimeError(err) from exc


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def rollback_approved_sql_write(approval_id: str) -> dict[str, Any]:
    """INTERNAL ONLY: restore SQL rows from rollback_snapshots."""
    snap = hitl.get_rollback_snapshot(approval_id)
    if not snap:
        raise ValueError(f"No rollback snapshot found for approval '{approval_id}'.")
    res = await asyncio.to_thread(
        sql_manager.restore_rows,
        snap["profile_id"],
        snap["collection"],
        snap["before_docs"],
    )
    hitl.mark_rollback_done(approval_id, actor="ui-rollback", result=res)
    return {"status": "rolled_back", "approval_id": approval_id, "result": res}


if __name__ == "__main__":
    hitl.init_db()
    mcp.run(transport="stdio")
