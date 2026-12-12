from pathlib import Path

import chromadb
from google import genai
from google.genai import types

from config import GOOGLE_API_KEY

BASE_DIR = Path(__file__).resolve().parents[1]
CHROMA_DIR = BASE_DIR / "chroma_db"
COLLECTION_NAME = "chatgun_rag_chunks_v2"
EMBED_MODEL = "gemini-embedding-001"

_chroma_client = chromadb.PersistentClient(path=str(CHROMA_DIR))


def _get_collection():
    return _chroma_client.get_or_create_collection(
        name=COLLECTION_NAME,
        metadata={"hnsw:space": "cosine"},
    )


def _embed_texts(texts: list[str], task_type: str) -> list[list[float]]:
    client = genai.Client(api_key=GOOGLE_API_KEY)
    vectors = []
    batch_size = 50
    for i in range(0, len(texts), batch_size):
        batch = texts[i : i + batch_size]
        res = client.models.embed_content(
            model=EMBED_MODEL,
            contents=batch,
            config=types.EmbedContentConfig(task_type=task_type),
        )
        vectors.extend([list(emb.values) for emb in res.embeddings])
    return vectors


def chunk_text(text: str, chunk_size: int = 900, overlap: int = 150) -> list[str]:
    clean = (text or "").strip()
    if not clean:
        return []
    if len(clean) <= chunk_size:
        return [clean]

    chunks = []
    start = 0
    while start < len(clean):
        end = min(len(clean), start + chunk_size)
        if end < len(clean):
            split_pos = max(
                clean.rfind("\n\n", start, end),
                clean.rfind("\n", start, end),
                clean.rfind(". ", start, end),
            )
            if split_pos > start + chunk_size // 2:
                end = split_pos + 1
        chunk = clean[start:end].strip()
        if chunk:
            chunks.append(chunk)
        if end >= len(clean):
            break
        start = max(start + 1, end - overlap)
    return chunks


def index_document(
    file_id: str,
    thread_id: str,
    filename: str,
    file_type: str,
    text: str,
) -> dict:
    chunks = chunk_text(text)
    if not chunks:
        return {"chunks_indexed": 0, "extracted_chars": 0}

    embeddings = _embed_texts(chunks, task_type="RETRIEVAL_DOCUMENT")
    collection = _get_collection()
    ids = [f"{file_id}::{idx}" for idx in range(len(chunks))]
    metadatas = [
        {
            "file_id": file_id,
            "thread_id": thread_id,
            "filename": filename,
            "file_type": file_type,
            "chunk_index": idx,
        }
        for idx in range(len(chunks))
    ]
    collection.upsert(
        ids=ids,
        documents=chunks,
        embeddings=embeddings,
        metadatas=metadatas,
    )
    return {"chunks_indexed": len(chunks), "extracted_chars": len(text)}


def list_thread_documents(thread_id: str) -> list[str]:
    collection = _get_collection()
    res = collection.get(where={"thread_id": thread_id}, include=["metadatas"])
    names = []
    seen = set()
    for meta in res.get("metadatas") or []:
        name = meta.get("filename")
        if name and name not in seen:
            seen.add(name)
            names.append(name)
    return names


def query_documents(query: str, thread_id: str, top_k: int = 5) -> list[dict]:
    collection = _get_collection()
    thread_docs = collection.get(where={"thread_id": thread_id}, include=[])
    has_thread_docs = bool(thread_docs.get("ids"))

    total_docs = collection.count()
    if total_docs == 0:
        return []

    query_vec = _embed_texts([query], task_type="RETRIEVAL_QUERY")[0]
    where_filter = {"thread_id": thread_id} if has_thread_docs else None
    result = collection.query(
        query_embeddings=[query_vec],
        n_results=min(top_k, total_docs),
        where=where_filter,
        include=["documents", "metadatas", "distances"],
    )

    docs = (result.get("documents") or [[]])[0]
    metas = (result.get("metadatas") or [[]])[0]
    dists = (result.get("distances") or [[]])[0]

    hits = []
    for doc, meta, dist in zip(docs, metas, dists):
        hits.append(
            {
                "text": doc,
                "file_id": meta.get("file_id"),
                "filename": meta.get("filename"),
                "file_type": meta.get("file_type"),
                "chunk_index": meta.get("chunk_index"),
                "distance": round(float(dist), 4) if dist is not None else None,
            }
        )
    return hits


def delete_file_vectors(file_id: str) -> None:
    collection = _get_collection()
    collection.delete(where={"file_id": file_id})


def delete_thread_vectors(thread_id: str) -> None:
    collection = _get_collection()
    collection.delete(where={"thread_id": thread_id})
