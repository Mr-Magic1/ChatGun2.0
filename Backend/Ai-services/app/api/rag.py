import asyncio

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from app.rag import indexer, loader, store

router = APIRouter(prefix="/rag")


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
    try:
        return await asyncio.to_thread(indexer.index_pdf, user_id, file_id, data)
    except loader.UnreadablePDF as error:
        raise HTTPException(422, str(error))


@router.delete("/files/{file_id}")
async def delete_file(file_id: str, user_id: str):
    await store.delete_async(user_id, file_id)
    return {"success": True}
