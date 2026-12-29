"""All ChromaDB code. Vectors belong to a user and a file, never to a chat."""
import asyncio
from functools import lru_cache

import chromadb

from app.config import CHROMA_DIR

BATCH = 1000
COLLECTION_NAME = "pdf_chunks"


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


def _where(user_id: str, file_ids: list[str]) -> dict:
    return {"$and": [{"user_id": user_id}, {"file_id": {"$in": file_ids}}]}


def _pack_meta(user_id: str, file_id: str, c: dict, order: int) -> dict:
    # ChromaDB forbids None metadata values; omit unset optional coordinates
    meta: dict = {
        "user_id": user_id,
        "file_id": file_id,
        "page": int(c.get("page") or 1),
        "order": order,
        "kind": str(c.get("kind") or "text"),
    }
    if c.get("filename"):
        meta["filename"] = str(c["filename"])
    if c.get("file_type"):
        meta["file_type"] = str(c["file_type"])
    if c.get("char_start") is not None:
        meta["char_start"] = int(c["char_start"])
    if c.get("char_end") is not None:
        meta["char_end"] = int(c["char_end"])
    if c.get("line_start") is not None:
        meta["line_start"] = int(c["line_start"])
    if c.get("line_end") is not None:
        meta["line_end"] = int(c["line_end"])
    if c.get("table_name"):
        meta["table_name"] = str(c["table_name"])
    return meta


def add(user_id: str, file_id: str, chunks: list[dict], vectors: list) -> None:
    import hashlib

    ns = hashlib.sha256(user_id.encode("utf-8")).hexdigest()[:8]
    delete(user_id, file_id)  # re-indexing replaces old chunks
    for i in range(0, len(chunks), BATCH):
        part = chunks[i : i + BATCH]
        _collection().add(
            ids=[f"{ns}:{file_id}:{i + j}" for j in range(len(part))],
            documents=[c["text"] for c in part],
            embeddings=vectors[i : i + BATCH],
            metadatas=[_pack_meta(user_id, file_id, c, i + j) for j, c in enumerate(part)],
        )


def search(user_id: str, file_ids: list[str], vector: list[float], k: int) -> list[dict]:
    if not file_ids or k <= 0:
        return []  # no files means no results, never "all files"
    where = _where(user_id, file_ids)
    matching_ids = _collection().get(where=where, include=[])["ids"]
    matching_count = len(matching_ids)
    if matching_count == 0:
        return []
    result = _collection().query(
        query_embeddings=[vector],
        n_results=min(k, matching_count),
        where=where,
        include=["documents", "metadatas", "distances"],
    )
    docs = result["documents"][0] if result.get("documents") else []
    metas = result["metadatas"][0] if result.get("metadatas") else []
    dists = result["distances"][0] if result.get("distances") else [0.0] * len(docs)
    rows = []
    for t, m, d in zip(docs, metas, dists):
        similarity = round(max(0.0, min(1.0, 1.0 - float(d))), 4)
        rows.append({"chunk_id": f"{m['file_id']}:{m.get('order', 0)}", "text": t, "vector_score": similarity, **m})
    return rows


def all_chunks(user_id: str, file_id: str) -> list[dict]:
    result = _collection().get(where=_where(user_id, [file_id]))
    rows = [{"chunk_id": cid, "text": t, **m} for cid, t, m in zip(result["ids"], result["documents"], result["metadatas"])]
    return sorted(rows, key=lambda r: r.get("order", 0))


def delete(user_id: str, file_id: str) -> None:
    _collection().delete(where=_where(user_id, [file_id]))


def health() -> dict:
    heartbeat = _client().heartbeat()
    count = _collection().count()
    return {
        "status": "ok",
        "collection": COLLECTION_NAME,
        "chunk_count": count,
        "chroma_dir": str(CHROMA_DIR),
        "heartbeat_ns": heartbeat,
    }


async def add_async(user_id: str, file_id: str, chunks: list[dict], vectors: list) -> None:
    await asyncio.to_thread(add, user_id, file_id, chunks, vectors)


async def search_async(user_id: str, file_ids: list[str], vector: list[float], k: int) -> list[dict]:
    return await asyncio.to_thread(search, user_id, file_ids, vector, k)


async def all_chunks_async(user_id: str, file_id: str) -> list[dict]:
    return await asyncio.to_thread(all_chunks, user_id, file_id)


async def delete_async(user_id: str, file_id: str) -> None:
    await asyncio.to_thread(delete, user_id, file_id)


async def health_async() -> dict:
    return await asyncio.to_thread(health)
