"""MongoDB query cost guard (`explain`), pre-flight Atlas scan warnings, and schema drift tracking."""
import json
import os
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pymongo import ASCENDING, DESCENDING

from db import (
    assert_read_only_pipeline,
    connection_manager,
    get_db,
    parse_json_value,
    resolve_db_name,
    serialize_bson,
    validate_collection_name,
)

DATA_DIR = Path(__file__).resolve().parents[1] / "data"
SCHEMA_DB_PATH = DATA_DIR / "hitl.sqlite"
DEFAULT_ATLAS_PREFLIGHT_THRESHOLD = 1000


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _preflight_threshold() -> int:
    try:
        return max(1, int(os.getenv("ATLAS_PREFLIGHT_WARN_DOCS", str(DEFAULT_ATLAS_PREFLIGHT_THRESHOLD))))
    except ValueError:
        return DEFAULT_ATLAS_PREFLIGHT_THRESHOLD


def _connect_schema_db() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(SCHEMA_DB_PATH, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS schema_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            profile_id TEXT NOT NULL,
            database TEXT NOT NULL,
            collection TEXT NOT NULL,
            sampled_documents INTEGER NOT NULL,
            fields_json TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
        """
    )
    return conn


def _collect_stages(plan: Any, stages: list[str]) -> None:
    if isinstance(plan, dict):
        stage = plan.get("stage")
        if isinstance(stage, str):
            stages.append(stage)
        for key in ("inputStage", "queryPlan", "outerStage", "innerStage"):
            if key in plan:
                _collect_stages(plan[key], stages)
        for key in ("inputStages", "shards", "winningPlan"):
            val = plan.get(key)
            if isinstance(val, list):
                for item in val:
                    _collect_stages(item, stages)
            elif isinstance(val, dict):
                _collect_stages(val, stages)
    elif isinstance(plan, list):
        for item in plan:
            _collect_stages(item, stages)


def _extract_index_recommendation(query: dict[str, Any], sort_spec: dict[str, Any] | None) -> dict[str, int]:
    """Build a simple Equality-Sort-Range index suggestion from query and sort keys."""
    eq_keys: dict[str, int] = {}
    range_keys: dict[str, int] = {}
    sort_keys: dict[str, int] = {}

    for field, val in query.items():
        if field.startswith("$"):
            continue
        if isinstance(val, dict) and any(k in {"$gt", "$gte", "$lt", "$lte", "$ne", "$regex"} for k in val):
            range_keys[field] = 1
        else:
            eq_keys[field] = 1

    if sort_spec:
        for field, direction in sort_spec.items():
            if not field.startswith("$"):
                sort_keys[field] = -1 if int(direction) < 0 else 1

    rec: dict[str, int] = {}
    for bucket in (eq_keys, sort_keys, range_keys):
        for field, direction in bucket.items():
            if field not in rec and field != "_id":
                rec[field] = direction
    return rec


def explain_query(
    collection: str,
    filter_json: str = "{}",
    sort_json: str | None = None,
    pipeline_json: str | None = None,
    database: str | None = None,
    profile_id: str | None = None,
) -> dict[str, Any]:
    """Run explain('executionStats') on a find or read-only aggregation and flag costly scans."""
    db_name = resolve_db_name(database, profile_id)
    coll_name = validate_collection_name(collection)
    db = get_db(db_name, profile_id)

    sort_dict = None
    if pipeline_json and pipeline_json.strip():
        pipeline = parse_json_value(pipeline_json, expected=list, label="pipeline_json")
        assert_read_only_pipeline(pipeline)
        query: dict[str, Any] = {}
        for stage in pipeline:
            if "$match" in stage and isinstance(stage["$match"], dict):
                query = stage["$match"]
                break
        cmd = {"explain": {"aggregate": coll_name, "pipeline": pipeline, "cursor": {}}, "verbosity": "executionStats"}
        mode = "aggregate"
    else:
        query = parse_json_value(filter_json, expected=dict, default={}, label="filter_json")
        find_cmd: dict[str, Any] = {"find": coll_name, "filter": query}
        if sort_json and sort_json.strip():
            sort_dict = parse_json_value(sort_json, expected=dict, label="sort_json")
            find_cmd["sort"] = {
                k: (DESCENDING if int(v) < 0 else ASCENDING) for k, v in sort_dict.items()
            }
        cmd = {"explain": find_cmd, "verbosity": "executionStats"}
        mode = "find"

    raw = db.command(cmd)
    planner = raw.get("queryPlanner") or {}
    stats = raw.get("executionStats") or {}
    if not planner and isinstance(raw.get("stages"), list) and raw["stages"]:
        first_cursor = raw["stages"][0].get("$cursor") or {}
        planner = first_cursor.get("queryPlanner") or {}
        stats = first_cursor.get("executionStats") or {}

    stages: list[str] = []
    _collect_stages(planner.get("winningPlan"), stages)
    unique_stages = list(dict.fromkeys(stages))
    uses_collscan = "COLLSCAN" in unique_stages
    has_sort_stage = "SORT" in unique_stages

    docs_examined = int(stats.get("totalDocsExamined", 0) or 0)
    keys_examined = int(stats.get("totalKeysExamined", 0) or 0)
    n_returned = int(stats.get("nReturned", 0) or 0)
    exec_ms = int(stats.get("executionTimeMillis", 0) or 0)
    ratio = round(docs_examined / max(1, n_returned), 2) if docs_examined else 0.0

    warnings: list[str] = []
    if uses_collscan:
        warnings.append("Query performs a full collection scan (COLLSCAN). Consider adding an index.")
    if has_sort_stage:
        warnings.append("Query performs an in-memory SORT stage; include sort keys in your index.")
    if docs_examined >= 100 and ratio >= 10.0:
        warnings.append(f"High scan ratio: examined {docs_examined} doc(s) to return {n_returned} ({ratio}x).")

    recommended = _extract_index_recommendation(query, sort_dict) if (uses_collscan or has_sort_stage or ratio >= 10.0) else {}

    return serialize_bson(
        {
            "profile_id": (profile_id or "local"),
            "database": db_name,
            "collection": coll_name,
            "mode": mode,
            "stages": unique_stages,
            "uses_collscan": uses_collscan,
            "has_in_memory_sort": has_sort_stage,
            "docs_examined": docs_examined,
            "keys_examined": keys_examined,
            "n_returned": n_returned,
            "examine_to_return_ratio": ratio,
            "execution_time_ms": exec_ms,
            "recommended_index_keys": recommended,
            "warnings": warnings,
        }
    )


def preflight_atlas_warning(
    *,
    profile_id: str | None,
    operation: str,
    query: dict[str, Any],
    estimated_docs: int,
) -> str | None:
    """Warn before large unfiltered reads/writes on Atlas profiles (to avoid burning RU/CPU)."""
    cfg = connection_manager.get_profile(profile_id)
    if cfg.mode != "atlas":
        return None
    threshold = _preflight_threshold()
    if not query and estimated_docs >= threshold:
        return (
            f"Pre-flight Atlas warning: unfiltered {operation} targets ~{estimated_docs} documents "
            f"on Atlas profile '{cfg.profile_id}'. Run explain_query or narrow the filter to reduce CPU/cost."
        )
    return None


def snapshot_collection_schema(
    collection: str,
    database: str | None = None,
    sample_size: int = 100,
    profile_id: str | None = None,
) -> dict[str, Any]:
    """Capture and persist the current inferred collection schema as a drift baseline."""
    from tools import read as read_tools

    pid = connection_manager.resolve_profile_id(profile_id)
    schema = read_tools.get_collection_schema(
        collection=collection, database=database, sample_size=sample_size, profile_id=pid
    )
    now = _now_iso()
    with _connect_schema_db() as conn:
        cur = conn.execute(
            """
            INSERT INTO schema_snapshots (profile_id, database, collection, sampled_documents, fields_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                pid,
                schema["database"],
                schema["collection"],
                schema["sampled_documents"],
                json.dumps(schema["fields"]),
                now,
            ),
        )
        snap_id = cur.lastrowid
    return {
        "snapshot_id": snap_id,
        "profile_id": pid,
        "database": schema["database"],
        "collection": schema["collection"],
        "sampled_documents": schema["sampled_documents"],
        "field_count": len(schema["fields"]),
        "fields": schema["fields"],
        "created_at": now,
    }


def detect_schema_drift(
    collection: str,
    database: str | None = None,
    sample_size: int = 100,
    profile_id: str | None = None,
) -> dict[str, Any]:
    """Compare current sampled schema against the latest stored baseline snapshot."""
    from tools import read as read_tools

    pid = connection_manager.resolve_profile_id(profile_id)
    db_name = resolve_db_name(database, pid)
    coll_name = validate_collection_name(collection)

    with _connect_schema_db() as conn:
        row = conn.execute(
            """
            SELECT * FROM schema_snapshots
            WHERE profile_id = ? AND database = ? AND collection = ?
            ORDER BY id DESC LIMIT 1
            """,
            (pid, db_name, coll_name),
        ).fetchone()

    if not row:
        return {
            "has_baseline": False,
            "has_drift": False,
            "profile_id": pid,
            "database": db_name,
            "collection": coll_name,
            "message": "No baseline snapshot found. Run snapshot_collection_schema first.",
        }

    baseline_fields = {f["field"]: set(f["types"]) for f in json.loads(row["fields_json"])}
    current = read_tools.get_collection_schema(
        collection=coll_name, database=db_name, sample_size=sample_size, profile_id=pid
    )
    current_fields = {f["field"]: set(f["types"]) for f in current["fields"]}

    new_fields = sorted(current_fields.keys() - baseline_fields.keys())
    missing_fields = sorted(baseline_fields.keys() - current_fields.keys())
    type_changes = []
    for field in sorted(baseline_fields.keys() & current_fields.keys()):
        old_t = baseline_fields[field]
        new_t = current_fields[field]
        if old_t != new_t:
            type_changes.append(
                {
                    "field": field,
                    "baseline_types": sorted(old_t),
                    "current_types": sorted(new_t),
                    "added_types": sorted(new_t - old_t),
                    "removed_types": sorted(old_t - new_t),
                }
            )

    has_drift = bool(new_fields or missing_fields or type_changes)
    return {
        "has_baseline": True,
        "has_drift": has_drift,
        "profile_id": pid,
        "database": db_name,
        "collection": coll_name,
        "baseline_snapshot_id": row["id"],
        "baseline_created_at": row["created_at"],
        "baseline_sampled_documents": row["sampled_documents"],
        "current_sampled_documents": current["sampled_documents"],
        "new_fields": new_fields,
        "missing_fields": missing_fields,
        "type_changes": type_changes,
    }
