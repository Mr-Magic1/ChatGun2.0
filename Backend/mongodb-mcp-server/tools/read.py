"""Read-only MongoDB tools. No HITL approval required."""
from collections import defaultdict
from typing import Any

from pymongo import ASCENDING, DESCENDING

from db import (
    assert_read_only_pipeline,
    get_client,
    get_db,
    get_default_db_name,
    get_max_query_limit,
    parse_json_value,
    resolve_db_name,
    serialize_bson,
    validate_collection_name,
)

MAX_DISTINCT_VALUES = 200


def list_databases(profile_id: str | None = None) -> dict[str, Any]:
    client = get_client(profile_id)
    info = client.admin.command("listDatabases")
    return serialize_bson(
        {
            "profile_id": (profile_id or "local"),
            "default_database": get_default_db_name(profile_id),
            "total_size_bytes": info.get("totalSize"),
            "databases": [
                {
                    "name": d["name"],
                    "size_on_disk": d.get("sizeOnDisk"),
                    "empty": d.get("empty", False),
                }
                for d in info.get("databases", [])
            ],
        }
    )


def list_collections(
    database: str | None = None,
    profile_id: str | None = None,
) -> dict[str, Any]:
    db_name = resolve_db_name(database, profile_id)
    db = get_db(db_name, profile_id)
    collections = []
    for info in db.list_collections():
        name = info["name"]
        ctype = info.get("type", "collection")
        count = None
        if ctype == "collection" and not name.startswith("system."):
            try:
                count = db[name].estimated_document_count()
            except Exception:
                count = None
        collections.append({"name": name, "type": ctype, "estimated_count": count})
    collections.sort(key=lambda c: c["name"])
    return {"profile_id": (profile_id or "local"), "database": db_name, "collections": collections}


def get_db_stats(
    database: str | None = None,
    profile_id: str | None = None,
) -> dict[str, Any]:
    db_name = resolve_db_name(database, profile_id)
    stats = get_db(db_name, profile_id).command("dbStats")
    return serialize_bson(
        {
            "profile_id": (profile_id or "local"),
            "database": db_name,
            "collections": stats.get("collections"),
            "views": stats.get("views"),
            "objects": stats.get("objects"),
            "data_size": stats.get("dataSize"),
            "storage_size": stats.get("storageSize"),
            "indexes": stats.get("indexes"),
            "index_size": stats.get("indexSize"),
        }
    )


def get_collection_schema(
    collection: str,
    database: str | None = None,
    sample_size: int = 50,
    profile_id: str | None = None,
) -> dict[str, Any]:
    db_name = resolve_db_name(database, profile_id)
    coll_name = validate_collection_name(collection)
    coll = get_db(db_name, profile_id)[coll_name]
    size = max(1, min(200, sample_size))
    docs = list(coll.find().limit(size))

    field_types: dict[str, set[str]] = defaultdict(set)
    field_counts: dict[str, int] = defaultdict(int)
    field_samples: dict[str, Any] = {}

    def walk(obj: dict[str, Any], prefix: str = "") -> None:
        for key, value in obj.items():
            full = f"{prefix}.{key}" if prefix else key
            tname = type(value).__name__
            field_types[full].add(tname)
            field_counts[full] += 1
            if full not in field_samples and value is not None:
                if isinstance(value, dict):
                    field_samples[full] = f"{{...{len(value)} keys}}"
                elif isinstance(value, list):
                    field_samples[full] = f"[...{len(value)} items]"
                else:
                    text = str(value)
                    field_samples[full] = text if len(text) <= 80 else text[:77] + "..."
            if isinstance(value, dict):
                walk(value, full)

    for doc in docs:
        walk(doc)

    total_sampled = len(docs)
    fields = [
        {
            "field": name,
            "types": sorted(field_types[name]),
            "present_in": field_counts[name],
            "coverage": round(field_counts[name] / total_sampled, 2) if total_sampled else 0.0,
            "sample": field_samples.get(name),
        }
        for name in sorted(field_types)
    ]
    return serialize_bson(
        {
            "profile_id": (profile_id or "local"),
            "database": db_name,
            "collection": coll_name,
            "estimated_total_documents": coll.estimated_document_count(),
            "sampled_documents": total_sampled,
            "fields": fields,
        }
    )


def get_indexes(
    collection: str,
    database: str | None = None,
    profile_id: str | None = None,
) -> dict[str, Any]:
    db_name = resolve_db_name(database, profile_id)
    coll_name = validate_collection_name(collection)
    indexes = list(get_db(db_name, profile_id)[coll_name].list_indexes())
    return serialize_bson(
        {
            "profile_id": (profile_id or "local"),
            "database": db_name,
            "collection": coll_name,
            "indexes": indexes,
        }
    )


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
    db_name = resolve_db_name(database, profile_id)
    coll_name = validate_collection_name(collection)
    query = parse_json_value(filter_json, expected=dict, default={}, label="filter_json")
    projection = (
        parse_json_value(projection_json, expected=dict, label="projection_json")
        if projection_json and projection_json.strip()
        else None
    )
    sort_spec = None
    if sort_json and sort_json.strip():
        raw_sort = parse_json_value(sort_json, expected=dict, label="sort_json")
        sort_spec = [
            (field, DESCENDING if int(direction) < 0 else ASCENDING)
            for field, direction in raw_sort.items()
        ]

    max_limit = get_max_query_limit(profile_id)
    safe_limit = max(1, min(max_limit, limit))
    safe_skip = max(0, skip)

    coll = get_db(db_name, profile_id)[coll_name]
    cursor = coll.find(query, projection)
    if sort_spec:
        cursor = cursor.sort(sort_spec)
    docs = list(cursor.skip(safe_skip).limit(safe_limit))
    total = coll.count_documents(query)

    from tools.guard import preflight_atlas_warning

    warning = preflight_atlas_warning(
        profile_id=profile_id, operation="find", query=query, estimated_docs=total
    )
    payload: dict[str, Any] = {
        "profile_id": (profile_id or "local"),
        "database": db_name,
        "collection": coll_name,
        "filter": query,
        "skip": safe_skip,
        "limit": safe_limit,
        "returned_count": len(docs),
        "total_matched": total,
        "documents": docs,
    }
    if warning:
        payload["preflight_warning"] = warning
    return serialize_bson(payload)


def count_documents(
    collection: str,
    filter_json: str = "{}",
    database: str | None = None,
    profile_id: str | None = None,
) -> dict[str, Any]:
    db_name = resolve_db_name(database, profile_id)
    coll_name = validate_collection_name(collection)
    query = parse_json_value(filter_json, expected=dict, default={}, label="filter_json")
    count = get_db(db_name, profile_id)[coll_name].count_documents(query)
    return serialize_bson(
        {
            "profile_id": (profile_id or "local"),
            "database": db_name,
            "collection": coll_name,
            "filter": query,
            "count": count,
        }
    )


def distinct_values(
    collection: str,
    field: str,
    filter_json: str = "{}",
    database: str | None = None,
    profile_id: str | None = None,
) -> dict[str, Any]:
    db_name = resolve_db_name(database, profile_id)
    coll_name = validate_collection_name(collection)
    clean_field = (field or "").strip()
    if not clean_field:
        raise ValueError("field cannot be empty.")
    query = parse_json_value(filter_json, expected=dict, default={}, label="filter_json")
    values = get_db(db_name, profile_id)[coll_name].distinct(clean_field, query)
    truncated = len(values) > MAX_DISTINCT_VALUES
    return serialize_bson(
        {
            "profile_id": (profile_id or "local"),
            "database": db_name,
            "collection": coll_name,
            "field": clean_field,
            "total_distinct": len(values),
            "truncated": truncated,
            "values": values[:MAX_DISTINCT_VALUES],
        }
    )


def aggregate_read_only(
    collection: str,
    pipeline_json: str,
    limit: int = 50,
    database: str | None = None,
    profile_id: str | None = None,
) -> dict[str, Any]:
    db_name = resolve_db_name(database, profile_id)
    coll_name = validate_collection_name(collection)
    pipeline = parse_json_value(pipeline_json, expected=list, label="pipeline_json")
    assert_read_only_pipeline(pipeline)

    max_limit = get_max_query_limit(profile_id)
    safe_limit = max(1, min(max_limit, limit))
    effective_pipeline = []
    has_limit = False
    for stage in pipeline:
        if isinstance(stage, dict) and "$limit" in stage:
            has_limit = True
            try:
                clamped = max(1, min(max_limit, int(stage["$limit"])))
            except (TypeError, ValueError):
                clamped = safe_limit
            effective_pipeline.append({**stage, "$limit": clamped})
        else:
            effective_pipeline.append(stage)
    if not has_limit:
        effective_pipeline.append({"$limit": safe_limit})

    results = list(get_db(db_name, profile_id)[coll_name].aggregate(effective_pipeline))
    return serialize_bson(
        {
            "profile_id": (profile_id or "local"),
            "database": db_name,
            "collection": coll_name,
            "returned_count": len(results),
            "results": results,
        }
    )
