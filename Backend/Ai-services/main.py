
from contextlib import asynccontextmanager

from pathlib import Path
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from dotenv import load_dotenv

from graphs.chatbot_graph import build_chatbot
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from services.file_registry import get_all_files, get_file , delete_file_record

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent
GENERATED_DIR = BASE_DIR / "generated_files"
CHECKPOINT_DB = BASE_DIR / "chatgun_checkpoints.sqlite"


# 1. Application lifespan
@asynccontextmanager
async def lifespan(app: FastAPI):
    async with AsyncSqliteSaver.from_conn_string(str(CHECKPOINT_DB)) as checkpointer:
        await checkpointer.setup()
        app.state.chatbot = build_chatbot(checkpointer)
        yield

# 2. FastAPI application
app = FastAPI(
    title="ChatGun AI SERVICE",
    description="AI backend for ChatGun 2.0",
    lifespan=lifespan
)

# 3. Request model
class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=10000)
    thread_id: str = Field(min_length=1, max_length=200)

# 4. Root endpoint
@app.get("/")
async def root():
    return {
        "status": "Success",
        "message": "ChatGun AI service is running"
    }


# 5. Normal chat endpoint
@app.post("/chat")
async def chat(request: ChatRequest):
    config = { "configurable": { "thread_id": request.thread_id } }
    try:
        result = await app.state.chatbot.ainvoke(
            {
                "messages": [
                    {
                        "role": "user",
                        "content": request.message
                    }
                ]
            },
            config=config
        )
        file_path = result.get("file_path")

        file_url = (
            f"/files/{Path(file_path).name}"
            if file_path
            else None
        )
        return {
            "success": True,
            "response": result["messages"][-1].content,
            "thread_id": request.thread_id,
            "intent": result["intent"],
            "file_type": result.get("file_type"),
            "file_id": result.get("file_id"),
            "file_url": file_url
        }

    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=str(e)
        )


def _extract_text(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "".join(
            block.get("text", "")
            for block in content
            if isinstance(block, dict) and block.get("type") == "text"
        )
    return ""


# 6. Streaming chat endpoint
@app.post("/chat/stream")
async def chatStream(request: ChatRequest):

    config = {"configurable": {"thread_id": request.thread_id}}

    async def generate():
        async for mode, payload in app.state.chatbot.astream(
            {
                "messages": [
                    {
                        "role": "user",
                        "content": request.message
                    }
                ]
            },
            config=config,
            stream_mode=["messages", "updates"]
        ):
            if mode == "messages":
                chunk, metadata = payload
                if metadata.get("langgraph_node") != "chat":
                    continue
                text = _extract_text(chunk.content)
                if text:
                    yield text
            elif mode == "updates":
                for node_name in ("calculation", "document", "image", "unknown"):
                    node_update = payload.get(node_name)
                    if node_update and node_update.get("messages"):
                        text = _extract_text(node_update["messages"][-1].content)
                        if text:
                            yield text

    try:
        return StreamingResponse(
            generate(),
            media_type="text/plain; charset=utf-8"
        )

    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=str(e)
        )

media_types = {
    ".pdf": "application/pdf",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}

def get_file_path(filename: str) -> Path:
    # Prevent directory traversal
    if not filename or Path(filename).name != filename:
        raise ValueError("Invalid filename")
    return GENERATED_DIR / filename


@app.get("/files/{filename}")
async def download_file(filename: str):

    try:
        path = get_file_path(filename)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail="Invalid filename"
        )
    if not path.is_file():
        raise HTTPException(
            status_code=404,
            detail="File not found"
        )

    suffix = path.suffix.lower()
    if suffix not in media_types:
        raise HTTPException(
            status_code=400,
            detail="Unsupported file type"
        )

    return FileResponse(
        path,
        filename=filename,
        media_type=media_types[suffix]
    )


@app.get("/files")
async def list_files():

    try:
        files = get_all_files()

        return {
            "success": True,
            "total_files": len(files),
            "files": [
                {
                    **file,
                    "download_url": f"/files/{file['filename']}",
                    "preview_url": f"/files/{file['file_id']}/preview"
                }
                for file in files
            ]
        }

    except Exception as e:
        raise HTTPException(
            status_code=500,
            detail=str(e)
        )


@app.get("/files/{file_id}/preview")
async def preview_file(file_id: str):

    # 1. Find metadata
    metadata = get_file(file_id)

    if not metadata:
        raise HTTPException(
            status_code=404,
            detail="File metadata not found"
        )

    # 2. Resolve the actual file
    filename = metadata["filename"]

    try:
        path = get_file_path(filename)
    except ValueError:
        raise HTTPException(
            status_code=400,
            detail="Invalid filename"
        )

    if not path.is_file():
        raise HTTPException(
            status_code=404,
            detail="Physical file not found"
        )

    # 3. Supported preview formats
    media_types = {
        "pdf": "application/pdf",
        "png": "image/png",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "webp": "image/webp"
    }

    file_type = metadata["file_type"].lower()

    if file_type not in media_types:
        raise HTTPException(
            status_code=415,
            detail="Preview is not supported for this file type"
        )

    # 4. Return file inline
    return FileResponse(
        path,
        media_type=media_types[file_type],
        headers={
            "Content-Disposition": "inline"
        }
    )


@app.delete("/files/{file_id}")
async def delete_generated_file(file_id: str):
    # 1. Find file metadata
    metadata = get_file(file_id)
    if not metadata:
        raise HTTPException(
            status_code=404,
            detail="File not found"
        )
    # 2. Resolve physical file safely
    try:
        path = get_file_path(metadata["filename"])

    except ValueError:
        raise HTTPException( status_code=400,  detail="Invalid filename"  )
    # 3. Delete physical file
    if path.exists():
        if not path.is_file():
            raise HTTPException(  status_code=400,  detail="Invalid file path"  )
        path.unlink()
    # 4. Delete metadata
    deleted = delete_file_record(file_id)
    if not deleted:
        raise HTTPException( status_code=500,  detail="Could not delete file metadata"  )

    return {
        "success": True,
        "message": "File deleted successfully",
        "file_id": file_id
    }
