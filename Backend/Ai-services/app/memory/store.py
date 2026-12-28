"""ChromaDB vector store for Long-Term Memory (strictly isolated by user, scope, sensitivity).

Cloud Gemini embeddings are NEVER called for `sensitivity == "local_only"` memories.
"""
import asyncio
from datetime import datetime, timezone
from functools import lru_cache
from typing import Any

import chromadb

from app.config import CHROMA_DIR
from app.rag import embeddings

COLLECTION_NAME = "long_term_memories"


@lru_cache
def _client():
    return chromadb.PersistentClient(path=str(CHROMA_DIR))


@lru_cache
def _collection():
    return _client().get_or_create_collection(
        COLLECTION_NAME,
        embedding_function=None,
        configuration={"hnsw": {"space": "cosine"}},
    )


def _to_epoch(iso_str: str | None) -> float:
    if not iso_str:
        return datetime.now(timezone.utc).timestamp()
    try:
        return datetime.fromisoformat(iso_str.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return datetime.now(timezone.utc).timestamp()


def upsert_memory(
    *,
    user_id: str,
    memory_id: str,
    content: str,
    mem_type: str = "semantic",
    scope: str = "global",
    sensitivity: str = "standard",
    pinned: bool = False,
    confidence: float = 0.8,
    updated_at: str | None = None,
) -> dict[str, Any]:
    """Embed & store standard memories; skip cloud embedding for local_only memories."""
    clean_sens = "local_only" if sensitivity == "local_only" else "standard"
    if clean_sens == "local_only":
        # Remove any stale cloud vector if sensitivity was upgraded to local_only
        delete_memory(user_id, memory_id)
        return {"indexed": False, "reason": "local_only_skipped_cloud_embeddings"}

    vector = embeddings.embed_documents([content])[0]
    metadata = {
        "user_id": user_id,
        "memory_id": memory_id,
        "type": mem_type,
        "scope": scope or "global",
        "sensitivity": clean_sens,
        "pinned": bool(pinned),
        "confidence": float(max(0.0, min(1.0, confidence))),
        "updated_ts": _to_epoch(updated_at),
    }
    _collection().upsert(
        ids=[f"{user_id}:{memory_id}"],
        documents=[content],
        embeddings=[vector],
        metadatas=[metadata],
    )
    return {"indexed": True, "collection": COLLECTION_NAME, "memory_id": memory_id}


def search_memories(
    *,
    user_id: str,
    query: str,
    scopes: list[str] | None = None,
    k: int = 12,
    include_local_only: bool = False,
) -> list[dict[str, Any]]:
    """Query ChromaDB for semantically similar standard memories."""
    if not query or not query.strip() or k <= 0:
        return []
    filters: list[dict[str, Any]] = [{"user_id": user_id}]
    if scopes:
        filters.append({"scope": {"$in": scopes}})
    if not include_local_only:
        filters.append({"sensitivity": "standard"})
    where = {"$and": filters} if len(filters) > 1 else filters[0]

    matching_ids = _collection().get(where=where, include=[])["ids"]
    if not matching_ids:
        return []

    vector = embeddings.embed_query(query)
    res = _collection().query(
        query_embeddings=[vector],
        n_results=min(k, len(matching_ids)),
        where=where,
        include=["documents", "metadatas", "distances"],
    )
    docs = res["documents"][0] if res.get("documents") else []
    metas = res["metadatas"][0] if res.get("metadatas") else []
    dists = res["distances"][0] if res.get("distances") else []

    out = []
    for doc, meta, dist in zip(docs, metas, dists):
        similarity = max(0.0, min(1.0, 1.0 - float(dist)))
        out.append({"content": doc, "similarity": round(similarity, 4), **meta})
    return out


def delete_memory(user_id: str, memory_id: str) -> None:
    _collection().delete(where={"$and": [{"user_id": user_id}, {"memory_id": memory_id}]})


def clear_user(user_id: str, scope: str | None = None) -> None:
    where: dict[str, Any] = (
        {"$and": [{"user_id": user_id}, {"scope": scope}]} if scope else {"user_id": user_id}
    )
    _collection().delete(where=where)


def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "collection": COLLECTION_NAME,
        "memory_count": _collection().count(),
    }


async def upsert_memory_async(**kwargs) -> dict[str, Any]:
    return await asyncio.to_thread(upsert_memory, **kwargs)


async def search_memories_async(**kwargs) -> list[dict[str, Any]]:
    return await asyncio.to_thread(search_memories, **kwargs)


async def delete_memory_async(user_id: str, memory_id: str) -> None:
    await asyncio.to_thread(delete_memory, user_id, memory_id)


async def clear_user_async(user_id: str, scope: str | None = None) -> None:
    await asyncio.to_thread(clear_user, user_id, scope)
