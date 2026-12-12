import base64
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from pydantic import BaseModel, Field

from graphs.chatbot_graph import build_chatbot
from graphs.state import KEEP_RECENT_MESSAGES, SUMMARY_THRESHOLD

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent
CHECKPOINT_DB = BASE_DIR / "chatgun_checkpoints.sqlite"

MIME_TYPES = {
    ".pdf": "application/pdf",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}


@asynccontextmanager
async def lifespan(app: FastAPI):
    async with AsyncSqliteSaver.from_conn_string(str(CHECKPOINT_DB)) as checkpointer:
        await checkpointer.setup()
        app.state.chatbot = build_chatbot(checkpointer)
        yield


app = FastAPI(
    title="ChatGun AI SERVICE",
    description="Internal AI compute & short-term memory service for ChatGun",
    lifespan=lifespan,
)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=10000)
    thread_id: str = Field(min_length=1, max_length=200)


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


def _consume_generated_file(file_path_str: str | None, file_type: str | None, file_title: str | None) -> dict | None:
    """Read generated temp file into base64 payload for the gateway server, then unlink temp file."""
    if not file_path_str:
        return None
    path = Path(file_path_str)
    if not path.is_file():
        return None
    try:
        raw_bytes = path.read_bytes()
        suffix = path.suffix.lower()
        resolved_type = (file_type or suffix.lstrip(".")).lower()
        mime_type = MIME_TYPES.get(suffix, "application/octet-stream")
        return {
            "filename": path.name,
            "display_name": (file_title or path.stem).strip() or path.name,
            "file_type": resolved_type,
            "mime_type": mime_type,
            "file_size": len(raw_bytes),
            "content_base64": base64.b64encode(raw_bytes).decode("ascii"),
        }
    finally:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass


def _delete_thread_checkpoints(thread_id: str) -> None:
    if not CHECKPOINT_DB.exists():
        return
    with sqlite3.connect(CHECKPOINT_DB) as conn:
        tables = {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            ).fetchall()
        }
        if "writes" in tables:
            conn.execute("DELETE FROM writes WHERE thread_id = ?", (thread_id,))
        if "checkpoints" in tables:
            conn.execute("DELETE FROM checkpoints WHERE thread_id = ?", (thread_id,))


@app.get("/")
async def root():
    return {
        "status": "Success",
        "message": "ChatGun AI service is running",
    }


def _build_memory_stats(values: dict) -> dict:
    messages = values.get("messages") or []
    total_messages = len(messages)
    summarized_count = values.get("summarized_count") or 0
    return {
        "total_messages": total_messages,
        "summarized_count": summarized_count,
        "active_window_count": max(0, total_messages - summarized_count),
        "summary_threshold": SUMMARY_THRESHOLD,
        "keep_recent": KEEP_RECENT_MESSAGES,
        "summarized_now": bool(values.get("summarized_now")),
        "summary": (values.get("summary") or "").strip(),
    }


@app.post("/chat")
async def chat(request: ChatRequest):
    config = {"configurable": {"thread_id": request.thread_id}}
    try:
        result = await app.state.chatbot.ainvoke(
            {
                "messages": [
                    {
                        "role": "user",
                        "content": request.message,
                    }
                ]
            },
            config=config,
        )
        response_text = _extract_text(result["messages"][-1].content)
        generated_file = _consume_generated_file(
            result.get("file_path"),
            result.get("file_type"),
            result.get("file_title"),
        )
        memory = _build_memory_stats(result)
        nodes_executed = ["supervisor", result["intent"]]
        if memory["summarized_now"]:
            nodes_executed.append("summarize")

        return {
            "success": True,
            "response": response_text,
            "thread_id": request.thread_id,
            "intent": result["intent"],
            "generated_file": generated_file,
            "memory": memory,
            "trace": {
                "nodes_executed": nodes_executed,
                "llm_model": "gemini-3.5-flash-lite",
                "stored_in": "Backend/Ai-services/chatgun_checkpoints.sqlite (LangGraph AsyncSqliteSaver)",
            },
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/chat/stream")
async def chat_stream(request: ChatRequest):
    config = {"configurable": {"thread_id": request.thread_id}}

    async def generate():
        async for mode, payload in app.state.chatbot.astream(
            {
                "messages": [
                    {
                        "role": "user",
                        "content": request.message,
                    }
                ]
            },
            config=config,
            stream_mode=["messages", "updates"],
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
        return StreamingResponse(generate(), media_type="text/plain; charset=utf-8")
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/memory/{thread_id}")
async def get_memory_status(thread_id: str):
    try:
        snapshot = await app.state.chatbot.aget_state(
            {"configurable": {"thread_id": thread_id}}
        )
        values = (snapshot.values or {}) if snapshot else {}
        memory = _build_memory_stats(values)
        return {
            "success": True,
            "thread_id": thread_id,
            "memory_message_count": memory["total_messages"],
            "memory": memory,
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.delete("/memory/{thread_id}")
async def clear_memory(thread_id: str):
    try:
        _delete_thread_checkpoints(thread_id)
        return {
            "success": True,
            "thread_id": thread_id,
            "message": "Thread short-term memory cleared",
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
