import asyncio
import base64
import json
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from langchain_core.messages import AIMessageChunk
from pydantic import BaseModel, Field

from app.config import MAX_MESSAGES
from app.logging_utils import get_logger, reset_log_context, set_log_context

router = APIRouter()
logger = get_logger("api.chat")


class FileRef(BaseModel):
    id: str
    name: str


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=10000)
    thread_id: str = Field(min_length=1, max_length=200)
    user_id: str = Field(min_length=1, max_length=200)
    files: list[FileRef] = []


def sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


def read_artifact(artifact: dict | None) -> dict | None:
    """Turn the temp file into base64 for the gateway, then delete it."""
    if not artifact:
        return None
    path = Path(artifact["path"])
    data = path.read_bytes()
    path.unlink(missing_ok=True)
    return {
        "filename": path.name,
        "display_name": artifact["title"],
        "file_type": artifact["file_type"],
        "mime_type": artifact["mime_type"],
        "content_base64": base64.b64encode(data).decode(),
    }


async def run_turn(graph, body: ChatRequest):
    config = {"configurable": {"thread_id": body.thread_id}}
    inputs = {
        "messages": [{"role": "user", "content": body.message}],
        "user_id": body.user_id,
        "files": [f.model_dump() for f in body.files],
    }
    text, nodes = "", []
    log_tokens = set_log_context(thread_id=body.thread_id)
    try:
        async for mode, payload in graph.astream(inputs, config, stream_mode=["messages", "updates"]):
            if mode == "messages":
                chunk, meta = payload
                # only stream AIMessageChunk tokens from the chat node (avoid final AIMessage duplicate)
                if meta.get("langgraph_node") == "chat" and isinstance(chunk, AIMessageChunk):
                    piece = str(chunk.text)
                    if piece:
                        text += piece
                        yield sse("token", {"text": piece})
                continue
            for node, update in payload.items():
                nodes.append(node)
                if node == "router":
                    yield sse("status", {"route": update["route"], "file_mode": update["file_mode"]})
                elif node == "chat" and not text and update.get("messages"):
                    text = str(update["messages"][-1].text)
                    if text:
                        yield sse("token", {"text": text})
                elif node in ("document", "image", "calculate", "database"):
                    text = str(update["messages"][-1].text)
                    yield sse("token", {"text": text})

        state = (await graph.aget_state(config)).values
        artifact = await asyncio.to_thread(read_artifact, state.get("artifact"))
        yield sse("done", {
            "response": text,
            "route": state["route"],
            "sources": state.get("sources", []),
            "artifact": artifact,
            "pending_approvals": state.get("pending_approvals", []),
            "memory": {
                "messages_in_window": len(state["messages"]),
                "summary_threshold": MAX_MESSAGES,
                "summary": state.get("summary", ""),
                "summarized_now": state.get("memory_updated", False),
            },
            "nodes_executed": nodes,
        })
    except Exception:
        logger.exception("Chat stream failed")
        yield sse("error", {"message": "Something went wrong while answering."})
    finally:
        reset_log_context(log_tokens)


@router.post("/chat/stream")
async def chat_stream(body: ChatRequest, request: Request):
    return StreamingResponse(run_turn(request.app.state.graph, body), media_type="text/event-stream")


@router.delete("/memory/{thread_id}")
async def delete_memory(thread_id: str, request: Request):
    await request.app.state.graph.checkpointer.adelete_thread(thread_id)
    return {"success": True}
