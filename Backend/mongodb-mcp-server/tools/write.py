"""Write/modification MongoDB helpers (dry-run preview + executor).

Every function here is invoked strictly AFTER Human-in-the-Loop approval via `hitl.py`.
"""
from typing import Any

from pymongo import ASCENDING, DESCENDING

from db import assert_write_allowed, get_db, parse_json_value, serialize_bson

MAX_INSERT_BATCH = 100
SAMPLE_PREVIEW_LIMIT = 5


def build_insert_spec(
    collection: str,
    documents_json: str,
    database: str | None = None,
    profile_id: str | None = None,
) -> tuple[str, str, dict[str, Any], dict[str, Any]]:
    db_name, coll_name = assert_write_allowed(database, collection, profile_id)
    parsed = parse_json_value(documents_json, expected=(dict, list), label="documents_json")
    docs = [parsed] if isinstance(parsed, dict) else parsed
    if not docs or not all(isinstance(d, dict) for d in docs):
        raise ValueError("documents_json must be a JSON object or non-empty array of objects.")
    if len(docs) > MAX_INSERT_BATCH:
        raise ValueError(f"Insert batch exceeds limit of {MAX_INSERT_BATCH} documents.")

    payload = {"documents": docs}
    preview = {
        "profile_id": profile_id or "local",
        "insert_count": len(docs),
        "sample_documents": docs[:SAMPLE_PREVIEW_LIMIT],
        "collection_exists": coll_name in get_db(db_name, profile_id).list_collection_names(),
    }
    return db_name, coll_name, payload, preview


def build_update_spec(
    collection: str,
    filter_json: str,
    update_json: str,
    *,
    many: bool = False,
    upsert: bool = False,
    database: str | None = None,
    profile_id: str | None = None,
) -> tuple[str, str, dict[str, Any], dict[str, Any]]:
    db_name, coll_name = assert_write_allowed(database, collection, profile_id)
    query = parse_json_value(filter_json, expected=dict, default={}, label="filter_json")
    update = parse_json_value(update_json, expected=dict, label="update_json")
    if not update:
        raise ValueError("update_json cannot be empty.")
    if not any(k.startswith("$") for k in update):
        raise ValueError(
            "update_json must use MongoDB update operators (e.g. {'$set': {...}})."
        )

    coll = get_db(db_name, profile_id)[coll_name]
    matched_count = coll.count_documents(query)
    sample_docs = list(coll.find(query).limit(SAMPLE_PREVIEW_LIMIT))
    payload = {"filter": query, "update": update, "many": bool(many), "upsert": bool(upsert)}
    preview: dict[str, Any] = {
        "profile_id": profile_id or "local",
        "mode": "update_many" if many else "update_one",
        "upsert": bool(upsert),
        "filter": query,
        "update": update,
        "matched_count": matched_count,
        "affected_estimate": matched_count if many else min(1, matched_count),
        "sample_matched_documents": sample_docs,
    }
    if many and not query:
        preview["warning"] = "EMPTY FILTER with many=True will update EVERY document in this collection!"
    else:
        from tools.guard import preflight_atlas_warning

        pf = preflight_atlas_warning(
            profile_id=profile_id, operation="update", query=query, estimated_docs=matched_count
        )
        if pf:
            preview["preflight_warning"] = pf
    return db_name, coll_name, payload, preview


def build_delete_spec(
    collection: str,
    filter_json: str,
    *,
    many: bool = False,
    database: str | None = None,
    profile_id: str | None = None,
) -> tuple[str, str, dict[str, Any], dict[str, Any]]:
    db_name, coll_name = assert_write_allowed(database, collection, profile_id)
    query = parse_json_value(filter_json, expected=dict, default={}, label="filter_json")

    coll = get_db(db_name, profile_id)[coll_name]
    matched_count = coll.count_documents(query)
    sample_docs = list(coll.find(query).limit(SAMPLE_PREVIEW_LIMIT))
    payload = {"filter": query, "many": bool(many)}
    preview: dict[str, Any] = {
        "profile_id": profile_id or "local",
        "mode": "delete_many" if many else "delete_one",
        "filter": query,
        "matched_count": matched_count,
        "affected_estimate": matched_count if many else min(1, matched_count),
        "sample_documents_to_delete": sample_docs,
    }
    if many and not query:
        preview["warning"] = "EMPTY FILTER with many=True will DELETE EVERY document in this collection!"
    else:
        from tools.guard import preflight_atlas_warning

        pf = preflight_atlas_warning(
            profile_id=profile_id, operation="delete", query=query, estimated_docs=matched_count
        )
        if pf:
            preview["preflight_warning"] = pf
    return db_name, coll_name, payload, preview


def build_create_collection_spec(
    collection: str,
    database: str | None = None,
    profile_id: str | None = None,
) -> tuple[str, str, dict[str, Any], dict[str, Any]]:
    db_name, coll_name = assert_write_allowed(database, collection, profile_id)
    exists = coll_name in get_db(db_name, profile_id).list_collection_names()
    return db_name, coll_name, {}, {"profile_id": profile_id or "local", "already_exists": exists}


def build_drop_collection_spec(
    collection: str,
    database: str | None = None,
    profile_id: str | None = None,
) -> tuple[str, str, dict[str, Any], dict[str, Any]]:
    db_name, coll_name = assert_write_allowed(database, collection, profile_id)
    db = get_db(db_name, profile_id)
    exists = coll_name in db.list_collection_names()
    doc_count = db[coll_name].count_documents({}) if exists else 0
    sample_docs = list(db[coll_name].find().limit(SAMPLE_PREVIEW_LIMIT)) if exists else []
    preview: dict[str, Any] = {
        "profile_id": profile_id or "local",
        "exists": exists,
        "document_count": doc_count,
        "sample_documents": sample_docs,
        "warning": f"PERMANENTLY drops collection '{db_name}.{coll_name}' and all {doc_count} document(s)!",
    }
    return db_name, coll_name, {}, preview


def build_create_index_spec(
    collection: str,
    keys_json: str,
    *,
    unique: bool = False,
    name: str | None = None,
    database: str | None = None,
    profile_id: str | None = None,
) -> tuple[str, str, dict[str, Any], dict[str, Any]]:
    db_name, coll_name = assert_write_allowed(database, collection, profile_id)
    keys = parse_json_value(keys_json, expected=dict, label="keys_json")
    if not keys:
        raise ValueError("keys_json cannot be empty.")
    payload = {
        "keys": {k: (-1 if int(v) < 0 else 1) for k, v in keys.items()},
        "unique": bool(unique),
        "name": (name or "").strip() or None,
    }
    preview = {
        "profile_id": profile_id or "local",
        "keys": payload["keys"],
        "unique": payload["unique"],
        "name": payload["name"],
    }
    return db_name, coll_name, payload, preview


def execute_write_operation(
    operation: str,
    db_name: str,
    coll_name: str,
    payload: dict[str, Any],
    profile_id: str | None = None,
) -> dict[str, Any]:
    """Execute a pre-validated, human-approved write operation against MongoDB."""
    db_name, coll_name = assert_write_allowed(db_name, coll_name, profile_id)
    db = get_db(db_name, profile_id)
    coll = db[coll_name]

    if operation == "insert_documents":
        docs = payload["documents"]
        if len(docs) == 1:
            res = coll.insert_one(docs[0])
            return serialize_bson(
                {
                    "database": db_name,
                    "collection": coll_name,
                    "inserted_count": 1,
                    "inserted_ids": [res.inserted_id],
                }
            )
        res = coll.insert_many(docs)
        return serialize_bson(
            {
                "database": db_name,
                "collection": coll_name,
                "inserted_count": len(res.inserted_ids),
                "inserted_ids": res.inserted_ids,
            }
        )

    if operation == "update_documents":
        fn = coll.update_many if payload.get("many") else coll.update_one
        res = fn(payload["filter"], payload["update"], upsert=bool(payload.get("upsert")))
        return serialize_bson(
            {
                "database": db_name,
                "collection": coll_name,
                "matched_count": res.matched_count,
                "modified_count": res.modified_count,
                "upserted_id": res.upserted_id,
            }
        )

    if operation == "delete_documents":
        fn = coll.delete_many if payload.get("many") else coll.delete_one
        res = fn(payload["filter"])
        return serialize_bson(
            {
                "database": db_name,
                "collection": coll_name,
                "deleted_count": res.deleted_count,
            }
        )

    if operation == "create_collection":
        if coll_name in db.list_collection_names():
            return {
                "database": db_name,
                "collection": coll_name,
                "created": False,
                "message": "Collection already exists.",
            }
        db.create_collection(coll_name)
        return {
            "database": db_name,
            "collection": coll_name,
            "created": True,
        }

    if operation == "drop_collection":
        existed = coll_name in db.list_collection_names()
        if existed:
            db.drop_collection(coll_name)
        return {
            "database": db_name,
            "collection": coll_name,
            "dropped": existed,
        }

    if operation == "create_index":
        keys = [
            (field, DESCENDING if int(direction) < 0 else ASCENDING)
            for field, direction in payload["keys"].items()
        ]
        kwargs: dict[str, Any] = {"unique": bool(payload.get("unique"))}
        if payload.get("name"):
            kwargs["name"] = payload["name"]
        index_name = coll.create_index(keys, **kwargs)
        return {
            "database": db_name,
            "collection": coll_name,
            "index_name": index_name,
        }

    raise ValueError(f"Unknown write operation: {operation}")


def capture_before_snapshot(
    operation: str,
    db_name: str,
    coll_name: str,
    payload: dict[str, Any],
    profile_id: str | None = None,
    max_docs: int = 500,
) -> tuple[list[dict[str, Any]], bool] | None:
    """Capture original matching documents before update/delete/drop for rollback."""
    import os

    if operation not in {"update_documents", "delete_documents", "drop_collection"}:
        return None
    try:
        cap = max(1, min(2000, int(os.getenv("ROLLBACK_MAX_DOCS", str(max_docs)))))
    except ValueError:
        cap = max_docs

    db = get_db(db_name, profile_id)
    if operation == "drop_collection":
        if coll_name not in db.list_collection_names():
            return [], False
        docs = list(db[coll_name].find().limit(cap + 1))
    else:
        query = payload.get("filter") or {}
        limit_n = cap + 1 if payload.get("many") else 1
        docs = list(db[coll_name].find(query).limit(limit_n))

    truncated = len(docs) > cap
    return docs[:cap], truncated


def restore_from_snapshot(
    *,
    operation: str,
    db_name: str,
    coll_name: str,
    before_docs: list[dict[str, Any]],
    profile_id: str | None = None,
) -> dict[str, Any]:
    """Restore original documents saved prior to an update/delete/drop operation."""
    db_name, coll_name = assert_write_allowed(db_name, coll_name, profile_id)
    coll = get_db(db_name, profile_id)[coll_name]
    restored = 0
    for doc in before_docs:
        if "_id" in doc:
            coll.replace_one({"_id": doc["_id"]}, doc, upsert=True)
        else:
            coll.insert_one(doc)
        restored += 1
    return serialize_bson(
        {
            "database": db_name,
            "collection": coll_name,
            "operation_reverted": operation,
            "restored_count": restored,
        }
    )
