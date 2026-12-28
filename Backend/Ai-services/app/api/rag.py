import asyncio

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field

from app.rag import bm25, indexer, loader, store, tables

router = APIRouter(prefix="/rag")


class TableQueryRequest(BaseModel):
    user_id: str
    file_ids: list[str] = Field(min_length=1)
    sql: str = Field(min_length=1, max_length=4000)
    limit: int = 100


@router.get("/health")
async def rag_health():
    try:
        return await store.health_async()
    except Exception as exc:
        raise HTTPException(503, f"ChromaDB unavailable: {exc}")


@router.post("/files")
async def index_file(
    file: UploadFile = File(...), file_id: str = Form(...), user_id: str = Form(...)
):
    data = await file.read()
    filename = file.filename or "document.pdf"
    try:
        return await asyncio.to_thread(indexer.index_file, user_id, file_id, data, filename)
    except loader.UnreadablePDF as error:
        raise HTTPException(422, str(error))


@router.get("/files/{file_id}/chunks")
async def get_file_chunks(file_id: str, user_id: str, limit: int = 200):
    max_items = max(1, min(int(limit or 200), 500))
    chunks, file_tables = await asyncio.gather(
        store.all_chunks_async(user_id, file_id),
        asyncio.to_thread(tables.list_tables_for_files, user_id, [file_id]),
    )
    return {
        "file_id": file_id,
        "total_chunks": len(chunks),
        "chunks": chunks[:max_items],
        "tables": file_tables,
    }


@router.post("/tables/query")
async def query_duckdb_tables(body: TableQueryRequest):
    try:
        return await asyncio.to_thread(
            tables.query_tables,
            body.user_id,
            body.file_ids,
            body.sql,
            body.limit,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc))


@router.delete("/files/{file_id}")
async def delete_file(file_id: str, user_id: str):
    await asyncio.gather(
        store.delete_async(user_id, file_id),
        asyncio.to_thread(bm25.delete_file, user_id, file_id),
        asyncio.to_thread(tables.delete_tables_for_file, user_id, file_id),
    )
    return {"success": True}
