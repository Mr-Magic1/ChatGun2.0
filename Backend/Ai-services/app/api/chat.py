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
from app.mcp_client import call_tool
from app.memory import commands, retriever

router = APIRouter()
logger = get_logger("api.chat")


class FileRef(BaseModel):
    id: str
    name: str


class DbProfileConfig(BaseModel):
    profile_id: str = "local"
    label: str = "Local MongoDB"
    env: str = "local"
    default_db: str | None = None
    policy: str = "hitl_writes"
    allow_system_db_writes: bool = False
    max_query_limit: int = 100
    uri: str | None = None


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=10000)
    thread_id: str = Field(min_length=1, max_length=200)
    user_id: str = Field(min_length=1, max_length=200)
    files: list[FileRef] = []
    db_profile_id: str = "local"
    db_profile: DbProfileConfig | None = None
    dry_run: bool = False
    incognito: bool = False
    pinned_memories: list[dict] = Field(default_factory=list)
    allow_local_only_memories: bool = False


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
    profile_id = (body.db_profile_id or "local").strip().lower() or "local"
    profile_meta = {
        "profile_id": profile_id,
        "label": body.db_profile.label if body.db_profile else "Local MongoDB",
        "env": body.db_profile.env if body.db_profile else "local",
        "default_db": body.db_profile.default_db if body.db_profile else None,
        "policy": body.db_profile.policy if body.db_profile else "hitl_writes",
    }

    # Sync non-local profile (incl. effective timed prod lock policy) before the turn; never pass URI into LLM state.
    if body.db_profile and profile_id != "local" and body.db_profile.uri:
        try:
            await call_tool(
                "register_connection_profile",
                {
                    "profile_id": profile_id,
                    "uri": body.db_profile.uri,
                    "default_db": body.db_profile.default_db,
                    "label": body.db_profile.label,
                    "env": body.db_profile.env,
                    "policy": body.db_profile.policy,
                    "allow_system_db_writes": body.db_profile.allow_system_db_writes,
                    "max_query_limit": body.db_profile.max_query_limit,
                },
                server="mongodb",
            )
        except Exception:
            logger.exception("Failed to register DB profile before chat turn", extra={"profile_id": profile_id})

    # Retrieve Long-Term Memory (never retrieve in Incognito or explicit remember/forget commands)
    allow_local_only = bool(body.allow_local_only_memories)
    safe_pinned = [
        m for m in body.pinned_memories
        if isinstance(m, dict) and (allow_local_only or m.get("sensitivity") != "local_only")
    ]
    memories_used: list[dict] = []
    if not body.incognito and not commands.parse_memory_command(body.message):
        try:
            memories_used = await asyncio.to_thread(
                retriever.retrieve_memories,
                user_id=body.user_id,
                query=body.message,
                scopes=["global", f"db_profile:{profile_id}", f"thread:{body.thread_id}"],
                pinned_memories=safe_pinned,
                local_only_candidates=[],
                include_local_only=allow_local_only,
            )
        except Exception:
            logger.warning("LTM retrieval failed; continuing without memories")
            memories_used = []

    inputs = {
        "messages": [{"role": "user", "content": body.message}],
        "user_id": body.user_id,
        "thread_id": body.thread_id,
        "files": [f.model_dump() for f in body.files],
        "db_profile_id": profile_id,
        "db_profile_meta": profile_meta,
        "dry_run": bool(body.dry_run),
        "incognito": bool(body.incognito),
        "allow_local_only_memories": allow_local_only,
        "memories_used": memories_used,
        "memory_action": None,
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
                elif node == "memory":
                    text = str(update["messages"][-1].text)
                    if (update.get("memory_action") or {}).get("action") != "forget":
                        yield sse("token", {"text": text})

        state = (await graph.aget_state(config)).values
        artifact = await asyncio.to_thread(read_artifact, state.get("artifact"))
        used_refs = [
            {
                "memory_id": m["memory_id"],
                "type": m.get("type", "semantic"),
                "content": m.get("content", ""),
                "scope": m.get("scope", "global"),
                "sensitivity": m.get("sensitivity", "standard"),
                "pinned": bool(m.get("pinned")),
                "score": m.get("score", 0.0),
            }
            for m in (state.get("memories_used") or [])
            if m.get("memory_id") and (allow_local_only or m.get("sensitivity") != "local_only")
        ]
        yield sse("done", {
            "response": text,
            "route": state["route"],
            "sources": state.get("sources", []),
            "artifact": artifact,
            "pending_approvals": state.get("pending_approvals", []),
            "memories_used": used_refs,
            "memory_action": state.get("memory_action"),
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
