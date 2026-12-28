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


def add(user_id: str, file_id: str, chunks: list[dict], vectors: list) -> None:
    delete(user_id, file_id)  # re-indexing replaces old chunks
    for i in range(0, len(chunks), BATCH):
        part = chunks[i : i + BATCH]
        _collection().add(
            ids=[f"{file_id}:{i + j}" for j in range(len(part))],
            documents=[c["text"] for c in part],
            embeddings=vectors[i : i + BATCH],
            metadatas=[
                {"user_id": user_id, "file_id": file_id, "page": c["page"], "order": i + j}
                for j, c in enumerate(part)
            ],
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
    )
    return [{"text": t, **m} for t, m in zip(result["documents"][0], result["metadatas"][0])]


def all_chunks(user_id: str, file_id: str) -> list[dict]:
    result = _collection().get(where=_where(user_id, [file_id]))
    rows = [{"text": t, **m} for t, m in zip(result["documents"], result["metadatas"])]
    return sorted(rows, key=lambda r: r["order"])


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
