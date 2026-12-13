import asyncio

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from app.rag import indexer, loader, store

router = APIRouter(prefix="/rag/files")


@router.post("")
async def index_file(
    file: UploadFile = File(...), file_id: str = Form(...), user_id: str = Form(...)
):
    data = await file.read()
    try:
        return await asyncio.to_thread(indexer.index_pdf, user_id, file_id, data)
    except loader.UnreadablePDF as error:
        raise HTTPException(422, str(error))


@router.delete("/{file_id}")
async def delete_file(file_id: str, user_id: str):
    await asyncio.to_thread(store.delete, user_id, file_id)
    return {"success": True}
