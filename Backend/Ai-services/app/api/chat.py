import asyncio
import base64
import json
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from langchain_core.messages import AIMessageChunk
from pydantic import BaseModel, Field

from app.config import CHAT_MODEL, MAX_MESSAGES
from app.llm import (
    LocalOnlyError,
    active_provider_info,
    assert_local_ready,
    get_router_status,
    is_local_provider,
    llm_routing_context,
    resolve_provider,
)
from app.logging_utils import get_logger, reset_log_context, set_log_context
from app.mcp_client import call_tool
from app.memory import commands, retriever
from app.utils.tracing import TurnTrace, reset_current_trace, set_current_trace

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
    llm_provider: str = ""
    local_only: bool = False
    resume_plan: bool = False
    approval_outcome: str = ""


class ResumePlanRequest(BaseModel):
    thread_id: str = Field(min_length=1, max_length=200)
    user_id: str = Field(min_length=1, max_length=200)
    files: list[FileRef] = []
    db_profile_id: str = "local"
    db_profile: DbProfileConfig | None = None
    dry_run: bool = False
    incognito: bool | None = None
    allow_local_only_memories: bool | None = None
    llm_provider: str = ""
    local_only: bool | None = None
    approval_outcome: str = "Approved and executed."


def sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


_ALLOWED_ARTIFACT_DIRS = (
    (Path(__file__).resolve().parents[3] / "mcp-server" / "generated").resolve(),
    (Path(__file__).resolve().parents[3] / "browser-mcp-server" / "screenshots").resolve(),
)


def read_artifact(artifact: dict | None) -> dict | None:
    """Turn the temp file into base64 for the gateway, then delete it."""
    if not artifact or not artifact.get("path"):
        return None
    path = Path(artifact["path"]).resolve()
    if not any(root in path.parents for root in _ALLOWED_ARTIFACT_DIRS):
        logger.warning("Blocked artifact read outside allowed output dirs", extra={"path": str(path)})
        return None
    if not path.is_file():
        return None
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

    if body.resume_plan:
        existing_snap = await graph.aget_state(config)
        existing_vals = existing_snap.values if existing_snap else {}
        if not existing_vals.get("plan"):
            yield sse("error", {"message": "No paused plan found for this thread to resume."})
            return
        if body.incognito is None:
            body.incognito = bool(existing_vals.get("incognito"))
        if body.allow_local_only_memories is None:
            body.allow_local_only_memories = bool(existing_vals.get("allow_local_only_memories"))

    # Hard Local-Only Privacy Routing: NEVER fall back to cloud LLM or cloud embeddings!
    force_local = bool(
        body.local_only
        or body.allow_local_only_memories
        or (body.db_profile and body.db_profile.policy == "local_only")
    )
    try:
        resolved_provider = resolve_provider(body.llm_provider, local_only=force_local)
        if force_local or is_local_provider(resolved_provider):
            await asyncio.to_thread(assert_local_ready, resolved_provider)
    except LocalOnlyError as exc:
        yield sse("error", {"message": str(exc), "local_only_blocked": True})
        return
    llm_info = active_provider_info(resolved_provider, local_only=force_local)

    # Retrieve Long-Term Memory (never retrieve in Incognito, explicit memory cmds, or plan resume)
    allow_local_only = bool(body.allow_local_only_memories or force_local) and is_local_provider(resolved_provider)
    safe_pinned = [
        m for m in body.pinned_memories
        if isinstance(m, dict) and (allow_local_only or m.get("sensitivity") != "local_only")
    ]
    memories_used: list[dict] = []
    trace = TurnTrace(user_id=body.user_id, thread_id=body.thread_id, model=llm_info["model"])
    trace_token = set_current_trace(trace)
    if not body.incognito and not body.resume_plan and not commands.parse_memory_command(body.message):
        t_ltm = trace.now_ms()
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
            trace.add_span(
                node="ltm_retrieve",
                offset_ms=t_ltm,
                duration_ms=trace.now_ms() - t_ltm,
                cache_hit=len(memories_used) > 0 and all(m.get("pinned") for m in memories_used),
                tool_io={"returned": len(memories_used)},
            )
        except Exception as exc:
            logger.warning("LTM retrieval failed; continuing without memories")
            trace.add_span(node="ltm_retrieve", offset_ms=t_ltm, duration_ms=trace.now_ms() - t_ltm, error=str(exc))
            memories_used = []

    inputs: dict = {
        "user_id": body.user_id,
        "thread_id": body.thread_id,
        "files": [f.model_dump() for f in body.files],
        "db_profile_id": profile_id,
        "db_profile_meta": profile_meta,
        "dry_run": bool(body.dry_run),
        "incognito": bool(body.incognito),
        "allow_local_only_memories": allow_local_only,
        "plan_resume": bool(body.resume_plan),
        "approval_outcome": body.approval_outcome or "",
    }
    if not body.resume_plan:
        inputs["messages"] = [{"role": "user", "content": body.message}]
        inputs["memories_used"] = memories_used
        inputs["memory_action"] = None

    text, nodes = "", []
    log_tokens = set_log_context(thread_id=body.thread_id)
    last_node_end_ms = trace.now_ms()
    active_node = "router"
    llm_ctx = llm_routing_context(provider=resolved_provider, local_only=force_local)
    llm_ctx.__enter__()
    try:
        async for mode, payload in graph.astream(
            inputs, config, stream_mode=["messages", "updates", "custom"]
        ):
            if mode == "custom":
                if isinstance(payload, dict) and payload.get("event"):
                    yield sse(payload["event"], payload.get("data") or {})
                continue
            if mode == "messages":
                chunk, meta = payload
                # only stream AIMessageChunk tokens from the chat node (avoid final AIMessage duplicate or sub-step chatter)
                if meta.get("langgraph_node") == "chat" and isinstance(chunk, AIMessageChunk):
                    piece = str(chunk.text)
                    if piece:
                        text += piece
                        yield sse("token", {"text": piece})
                continue
            for node, update in payload.items():
                nodes.append(node)
                active_node = node
                now_ms = trace.now_ms()
                span_dur = max(0.0, now_ms - last_node_end_ms)
                last_node_end_ms = now_ms

                # Extract token usage from AIMessage if provided, otherwise estimate ~4 chars/token
                in_tok, out_tok = 0, 0
                if isinstance(update, dict) and update.get("messages"):
                    last_msg = update["messages"][-1]
                    um = getattr(last_msg, "usage_metadata", None)
                    if isinstance(um, dict) and (um.get("input_tokens") or um.get("output_tokens")):
                        in_tok = int(um.get("input_tokens") or 0)
                        out_tok = int(um.get("output_tokens") or 0)
                    elif node in ("chat", "synthesizer", "document", "image", "calculate", "database"):
                        out_tok = max(1, len(str(getattr(last_msg, "text", "") or "")) // 4)
                        in_tok = max(1, len(body.message) // 4)

                rag_scores = None
                if node == "retrieve" and isinstance(update, dict) and update.get("sources"):
                    rag_scores = [
                        {
                            "file": s.get("name"),
                            "page": s.get("page"),
                            "vector_score": s.get("vector_score"),
                            "bm25_score": s.get("bm25_score"),
                            "rrf_score": s.get("rrf_score"),
                            "rerank_score": s.get("rerank_score"),
                            "matched_by": s.get("matched_by"),
                        }
                        for s in update["sources"]
                    ]

                trace.add_span(
                    node=node,
                    offset_ms=now_ms - span_dur,
                    duration_ms=span_dur,
                    input_tokens=in_tok,
                    output_tokens=out_tok,
                    rag_scores=rag_scores,
                    tool_io={"route": update.get("route")} if node == "router" and isinstance(update, dict) else None,
                )

                if node == "router":
                    yield sse("status", {"route": update["route"], "file_mode": update["file_mode"]})
                elif node == "chat" and not text and update.get("messages"):
                    text = str(update["messages"][-1].text)
                    if text:
                        yield sse("token", {"text": text})
                elif node in ("document", "image", "calculate", "database", "sql", "synthesizer"):
                    text = str(update["messages"][-1].text)
                    yield sse("token", {"text": text})
                elif node == "memory":
                    text = str(update["messages"][-1].text)
                    if (update.get("memory_action") or {}).get("action") != "forget":
                        yield sse("token", {"text": text})

        state = (await graph.aget_state(config)).values
        raw_artifact = state.get("artifact")
        artifact = await asyncio.to_thread(read_artifact, raw_artifact)
        if raw_artifact:
            try:
                await graph.aupdate_state(config, {"artifact": None})
            except Exception:
                pass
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
            "data_blocks": state.get("data_blocks", []),
            "memories_used": used_refs,
            "memory_action": state.get("memory_action"),
            "plan": state.get("plan") or [],
            "plan_paused": bool(state.get("plan_paused")),
            "memory": {
                "messages_in_window": len(state["messages"]),
                "summary_threshold": MAX_MESSAGES,
                "summary": state.get("summary", ""),
                "summarized_now": state.get("memory_updated", False),
            },
            "nodes_executed": nodes,
            "llm_info": llm_info,
            "trace": trace.finalize(),
        })
    except LocalOnlyError as exc:
        yield sse("error", {"message": str(exc), "local_only_blocked": True, "trace": trace.finalize()})
    except Exception as exc:
        logger.exception("Chat stream failed")
        trace.add_span(
            node=active_node,
            offset_ms=last_node_end_ms,
            duration_ms=max(0.0, trace.now_ms() - last_node_end_ms),
            error=str(exc),
        )
        yield sse("error", {"message": "Something went wrong while answering.", "trace": trace.finalize()})
    finally:
        llm_ctx.__exit__(None, None, None)
        reset_current_trace(trace_token)
        reset_log_context(log_tokens)


@router.get("/llm/status")
async def llm_status():
    return await asyncio.to_thread(get_router_status)


@router.post("/chat/stream")
async def chat_stream(body: ChatRequest, request: Request):
    return StreamingResponse(run_turn(request.app.state.graph, body), media_type="text/event-stream")


@router.post("/chat/plan/resume")
async def resume_plan(body: ResumePlanRequest, request: Request):
    chat_req = ChatRequest(
        message="Resume plan",
        thread_id=body.thread_id,
        user_id=body.user_id,
        files=body.files,
        db_profile_id=body.db_profile_id,
        db_profile=body.db_profile,
        dry_run=body.dry_run,
        incognito=bool(body.incognito) if body.incognito is not None else False,
        allow_local_only_memories=bool(body.allow_local_only_memories) if body.allow_local_only_memories is not None else False,
        llm_provider=body.llm_provider,
        local_only=bool(body.local_only) if body.local_only is not None else False,
        resume_plan=True,
        approval_outcome=body.approval_outcome,
    )
    return StreamingResponse(run_turn(request.app.state.graph, chat_req), media_type="text/event-stream")


class SeedMemoryRequest(BaseModel):
    thread_id: str = Field(min_length=1, max_length=200)
    messages: list[dict] = Field(default_factory=list)
    summary: str = ""


@router.post("/memory/seed")
async def seed_memory(body: SeedMemoryRequest, request: Request):
    """Populate a brand-new forked thread's SQLite checkpoint from MongoDB history."""
    from langchain_core.messages import AIMessage, HumanMessage

    lc_msgs = []
    for m in body.messages:
        role = str(m.get("role") or "").lower()
        content = str(m.get("content") or "")
        if not content:
            continue
        lc_msgs.append(HumanMessage(content) if role == "user" else AIMessage(content))

    config = {"configurable": {"thread_id": body.thread_id}}
    values: dict = {"messages": lc_msgs}
    if body.summary:
        values["summary"] = body.summary
    await request.app.state.graph.aupdate_state(config, values)
    return {"success": True, "thread_id": body.thread_id, "seeded_count": len(lc_msgs)}


@router.delete("/memory/{thread_id}")
async def delete_memory(thread_id: str, request: Request):
    await request.app.state.graph.checkpointer.adelete_thread(thread_id)
    return {"success": True}
