import asyncio
import base64
import json
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from langchain_core.messages import AIMessageChunk
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from pydantic import BaseModel, Field

from graphs.chatbot_graph import build_chatbot
from graphs.state import KEEP_RECENT_MESSAGES, SUMMARY_THRESHOLD
from rag import (
    delete_file_vectors,
    delete_thread_vectors,
    extract_text_from_file,
    index_document,
)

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

        print("Chatbot initialized successfully!")
        print("Chatbot type:", type(app.state.chatbot))
        print(app.state.chatbot.get_graph().draw_ascii())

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
            "rag_sources": result.get("rag_sources") or [],
            "memory": memory,
            "trace": {
                "nodes_executed": nodes_executed,
                "llm_model": "gemini-3.5-flash-lite",
                "stored_in": "Backend/Ai-services/chatgun_checkpoints.sqlite (LangGraph AsyncSqliteSaver)",
            },
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


def _sse_event(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


@app.post("/chat/stream")
async def chat_stream(request: ChatRequest):
    config = {"configurable": {"thread_id": request.thread_id}}

    async def generate():
        nodes_executed = []
        detected_intent = "chat"
        collected_text = []
        file_info = None
        rag_sources = []

        try:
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
                    if not isinstance(chunk, AIMessageChunk):
                        continue
                    if metadata.get("langgraph_node") not in ("chat", "rag"):
                        continue
                    text = _extract_text(chunk.content)
                    if text:
                        collected_text.append(text)
                        yield _sse_event("token", {"text": text})

                elif mode == "updates":
                    if "supervisor" in payload:
                        nodes_executed.append("supervisor")
                        detected_intent = (payload["supervisor"] or {}).get("intent", detected_intent)
                        yield _sse_event("status", {"stage": "routing", "intent": detected_intent})

                    for worker in ("chat", "calculation", "document", "image", "rag", "unknown"):
                        if worker in payload:
                            nodes_executed.append(worker)
                            node_out = payload[worker] or {}
                            if node_out.get("messages") and (
                                worker not in ("chat", "rag") or not collected_text
                            ):
                                text = _extract_text(node_out["messages"][-1].content)
                                if text:
                                    collected_text.append(text)
                                    yield _sse_event("token", {"text": text})
                            if node_out.get("file_path"):
                                file_info = (
                                    node_out.get("file_path"),
                                    node_out.get("file_type"),
                                    node_out.get("file_title"),
                                )
                            if node_out.get("rag_sources"):
                                rag_sources = node_out.get("rag_sources")

                    if "summarize" in payload:
                        nodes_executed.append("summarize")

            generated_file = _consume_generated_file(*file_info) if file_info else None
            snapshot = await app.state.chatbot.aget_state(config)
            memory = _build_memory_stats((snapshot.values or {}) if snapshot else {})

            yield _sse_event(
                "done",
                {
                    "success": True,
                    "response": "".join(collected_text),
                    "thread_id": request.thread_id,
                    "intent": detected_intent,
                    "generated_file": generated_file,
                    "rag_sources": rag_sources,
                    "memory": memory,
                    "trace": {
                        "nodes_executed": nodes_executed,
                        "llm_model": "gemini-3.5-flash-lite",
                        "stored_in": "Backend/Ai-services/chatgun_checkpoints.sqlite (LangGraph AsyncSqliteSaver)",
                    },
                },
            )
        except Exception as e:
            yield _sse_event("error", {"message": str(e)})

    return StreamingResponse(
        generate(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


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


@app.post("/rag/index")
async def rag_index_file(
    file: UploadFile = File(...),
    file_id: str = Form(...),
    thread_id: str = Form(...),
    file_type: str = Form(""),
):
    try:
        raw_bytes = await file.read()
        if not raw_bytes:
            raise HTTPException(status_code=400, detail="Uploaded file is empty")

        filename = file.filename or "uploaded_file"
        mime_type = file.content_type or ""
        resolved_type = (file_type or Path(filename).suffix.lstrip(".") or "bin").lower()

        extracted_text = await asyncio.to_thread(
            extract_text_from_file, raw_bytes, filename, mime_type
        )
        stats = await asyncio.to_thread(
            index_document, file_id, thread_id, filename, resolved_type, extracted_text
        )

        return {
            "success": True,
            "file_id": file_id,
            "thread_id": thread_id,
            "filename": filename,
            "chunks_indexed": stats["chunks_indexed"],
            "extracted_chars": stats["extracted_chars"],
            "stored_in": "Backend/Ai-services/chroma_db (ChromaDB + gemini-embedding-001)",
        }
    except HTTPException:
        raise
    except Exception as e:
        import traceback
        traceback.print_exc()
        raise HTTPException(status_code=500, detail=str(e))


@app.delete("/rag/file/{file_id}")
async def rag_delete_file(file_id: str):
    try:
        await asyncio.to_thread(delete_file_vectors, file_id)
        return {"success": True, "file_id": file_id}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.delete("/rag/thread/{thread_id}")
async def rag_delete_thread(thread_id: str):
    try:
        await asyncio.to_thread(delete_thread_vectors, thread_id)
        return {"success": True, "thread_id": thread_id}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
