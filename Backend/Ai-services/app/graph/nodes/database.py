"""Database node connected to Backend/mongodb-mcp-server via the persistent MCP pool.

Features:
- Supports native LLM tool calling (`bind_tools`) when available, with automatic
  fallback to structured-output planning (`DatabaseStep`).
- Structured pagination for large tool results (keeps valid JSON + metadata +
  `_pagination` hint instead of blind 8000-char string truncation).
- Read-only tools execute immediately; write tools return `status: "approval_required"`.
- Internal tools and server-injected firewall arguments are hidden/enforced server-side.
"""
import json
from typing import Any

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from pydantic import BaseModel, Field

from app.config import DB_NATIVE_TOOL_CALLING
from app.graph import prompts
from app.graph.context import build_messages
from app.graph.state import ChatState
from app.llm import get_llm
from app.logging_utils import get_logger, get_request_id
from app.mcp_client import call_tool, list_tools
from app.utils.data_blocks import extract_data_block

logger = get_logger("node.database")

MAX_STEPS = 6
MAX_OBS_CHARS = 6000
BLOCKED_FOR_LLM = frozenset(
    {
        "execute_approved_write",
        "rollback_approved_write",
        "reject_pending_write",
        "register_connection_profile",
        "remove_connection_profile",
        "configure_atlas_api_credentials",
    }
)
SERVER_INJECTED_ARGS = frozenset(
    {"profile_id", "user_id", "thread_id", "correlation_id", "dry_run"}
)
_PAGINATED_KEYS = ("documents", "results", "rows", "entries", "approvals", "collections", "databases", "alerts")


class DatabaseStep(BaseModel):
    thought: str = Field(default="", description="Brief reasoning for the next step")
    tool_name: str | None = Field(
        default=None,
        description="Name of the MongoDB MCP tool to call next, or null when ready to answer",
    )
    arguments_json: str = Field(
        default="{}",
        description="Valid JSON object string of arguments for tool_name",
    )
    final_answer: str = Field(
        default="",
        description="Clear Markdown answer for the user when tool_name is null",
    )


def _format_tools(tools: list[dict[str, Any]]) -> str:
    lines = []
    for t in tools:
        schema = t.get("input_schema") or {}
        props = {k: v for k, v in schema.get("properties", {}).items() if k not in SERVER_INJECTED_ARGS}
        required = set(schema.get("required", []))
        params = ", ".join(
            f"{k}{'' if k in required else '?'}: {v.get('type', 'any')}"
            for k, v in props.items()
        )
        lines.append(f"- `{t['name']}({params})`: {t.get('description') or ''}")
    return "\n".join(lines)


def _to_native_tool_specs(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    specs = []
    for t in tools:
        schema = t.get("input_schema") or {}
        raw_props = schema.get("properties") or {}
        clean_props = {}
        for k, v in raw_props.items():
            if k in SERVER_INJECTED_ARGS or not isinstance(v, dict):
                continue
            prop_type = v.get("type", "string")
            if isinstance(prop_type, list):
                prop_type = next((p for p in prop_type if p != "null"), "string")
            if prop_type not in ("string", "integer", "number", "boolean", "array", "object"):
                prop_type = "string"
            clean_props[k] = {
                "type": prop_type,
                "description": str(v.get("description") or "")[:300],
            }
        clean_req = [
            r for r in (schema.get("required") or [])
            if r in clean_props
        ]
        specs.append(
            {
                "type": "function",
                "function": {
                    "name": t["name"],
                    "description": str(t.get("description") or "")[:500],
                    "parameters": {
                        "type": "object",
                        "properties": clean_props,
                        "required": clean_req,
                    },
                },
            }
        )
    return specs


def _paginate_observation(value: Any, max_chars: int = MAX_OBS_CHARS) -> str:
    """Serialize MCP output cleanly as valid JSON, paginating list payloads instead of blind slicing."""
    text = json.dumps(value, ensure_ascii=False, indent=2)
    if len(text) <= max_chars:
        return text

    if isinstance(value, dict):
        # Find the largest list field to paginate cleanly while preserving all metadata
        list_key = None
        list_len = 0
        for key in _PAGINATED_KEYS:
            val = value.get(key)
            if isinstance(val, list) and len(val) > list_len:
                list_key, list_len = key, len(val)
        if list_key is None:
            for key, val in value.items():
                if isinstance(val, list) and len(val) > list_len:
                    list_key, list_len = key, len(val)

        if list_key is not None and list_len > 0:
            base = {k: v for k, v in value.items() if k != list_key}
            kept: list[Any] = []
            items = value[list_key]
            for item in items:
                candidate = {
                    **base,
                    list_key: [*kept, item],
                    "_pagination": {
                        "field": list_key,
                        "shown": len(kept) + 1,
                        "total_in_page": list_len,
                        "truncated_items": list_len - (len(kept) + 1),
                        "next_skip": int(value.get("skip") or 0) + len(kept) + 1,
                        "hint": "Request next page with `skip` / smaller `limit` or add a projection/filter.",
                    },
                }
                if len(json.dumps(candidate, ensure_ascii=False, indent=2)) > max_chars and kept:
                    break
                kept.append(item)
            final_obj = {
                **base,
                list_key: kept,
                "_pagination": {
                    "field": list_key,
                    "shown": len(kept),
                    "total_in_page": list_len,
                    "truncated_items": list_len - len(kept),
                    "next_skip": int(value.get("skip") or 0) + len(kept),
                    "hint": "Request next page with `skip` / smaller `limit` or add a projection/filter.",
                },
            }
            return json.dumps(final_obj, ensure_ascii=False, indent=2)

        # Fallback: preserve keys as valid JSON, trimming overly long string values
        trimmed = {
            k: (v[:800] + "...(trimmed)" if isinstance(v, str) and len(v) > 800 else v)
            for k, v in value.items()
        }
        out = json.dumps(trimmed, ensure_ascii=False, indent=2)
        if len(out) <= max_chars:
            return out
        return json.dumps(
            {
                "truncated": True,
                "keys": list(value.keys()),
                "preview": out[: max(400, max_chars - 200)],
                "hint": "Narrow your query filter, limit, or projection.",
            },
            ensure_ascii=False,
        )

    return json.dumps(
        {
            "truncated": True,
            "preview": text[: max(400, max_chars - 200)],
            "hint": "Narrow your query filter, limit, or projection.",
        },
        ensure_ascii=False,
    )


def _inject_firewall_args(
    tool_def: dict[str, Any] | None,
    raw_args: dict[str, Any],
    *,
    profile_id: str,
    user_id: str,
    thread_id: str,
    dry_run: bool,
) -> dict[str, Any]:
    args = dict(raw_args or {})
    props = (tool_def or {}).get("input_schema", {}).get("properties", {})
    if "profile_id" in props:
        args["profile_id"] = profile_id
    if "user_id" in props:
        args["user_id"] = user_id
    if "thread_id" in props:
        args["thread_id"] = thread_id
    if "correlation_id" in props:
        args["correlation_id"] = get_request_id()
    if "dry_run" in props:
        args["dry_run"] = dry_run
    return args


def _pending_fallback_msg(pending_approvals: list[dict]) -> str:
    if pending_approvals:
        first = pending_approvals[0]
        return (
            f"Human-in-the-loop approval is required before modifying "
            f"`{first.get('database', '?')}.{first.get('collection', '?')}` "
            f"(risk: **{first.get('risk', 'HIGH')}**, approval ID: `{first.get('approval_id', '')}`). "
            "No changes were made yet — review the preview below to approve or reject."
        )
    return "Reached the maximum database inspection steps. Please narrow your query."


async def _run_native_loop(
    llm: Any,
    convo: list,
    allowed_tools: list[dict[str, Any]],
    allowed_names: set[str],
    ctx: dict[str, Any],
    pending_approvals: list[dict],
    data_blocks: list[dict],
) -> tuple[str | None, bool]:
    """Run native `bind_tools` loop. Returns (answer, used_native)."""
    specs = _to_native_tool_specs(allowed_tools)
    bound = llm.bind_tools(specs)
    messages = list(convo)

    for _ in range(MAX_STEPS):
        reply = await bound.ainvoke(messages)
        tool_calls = getattr(reply, "tool_calls", None) or []
        if not tool_calls:
            text = str(getattr(reply, "text", None) or getattr(reply, "content", "") or "").strip()
            return text or "Done.", True

        messages.append(reply)
        for tc in tool_calls:
            name = tc.get("name") or ""
            raw_args = tc.get("args") or {}
            tc_id = tc.get("id") or name
            if name not in allowed_names:
                obs = {"error": f"Tool '{name}' is not available to the assistant."}
            elif not isinstance(raw_args, dict):
                obs = {"error": "Tool arguments must be an object."}
            else:
                try:
                    tdef = next((t for t in allowed_tools if t["name"] == name), None)
                    args = _inject_firewall_args(tdef, raw_args, **ctx)
                    obs = await call_tool(name, args, server="mongodb", timeout=60)
                    blk = extract_data_block(
                        name, args, obs, profile_id=ctx["profile_id"], block_id=f"db_{len(data_blocks) + 1}"
                    )
                    if blk:
                        data_blocks.append(blk)
                except Exception as exc:
                    obs = {"error": str(exc)}
            if isinstance(obs, dict) and obs.get("status") == "approval_required":
                pending_approvals.append(obs)
            messages.append(ToolMessage(content=_paginate_observation(obs), tool_call_id=tc_id))

    return _pending_fallback_msg(pending_approvals), True


async def _run_structured_loop(
    llm: Any,
    convo: list,
    allowed_tools: list[dict[str, Any]],
    allowed_names: set[str],
    ctx: dict[str, Any],
    pending_approvals: list[dict],
    data_blocks: list[dict],
) -> str:
    planner = llm.with_structured_output(DatabaseStep)
    messages = list(convo)

    for _ in range(MAX_STEPS):
        step = await planner.ainvoke(messages)
        if not step.tool_name:
            return (step.final_answer or "").strip() or "Done."

        if step.tool_name not in allowed_names:
            obs = {"error": f"Tool '{step.tool_name}' is not available to the assistant."}
        else:
            try:
                raw_args = json.loads(step.arguments_json or "{}")
                if not isinstance(raw_args, dict):
                    raise ValueError("arguments_json must decode to a JSON object")
                tdef = next((t for t in allowed_tools if t["name"] == step.tool_name), None)
                args = _inject_firewall_args(tdef, raw_args, **ctx)
                obs = await call_tool(step.tool_name, args, server="mongodb", timeout=60)
                blk = extract_data_block(
                    step.tool_name, args, obs, profile_id=ctx["profile_id"], block_id=f"db_{len(data_blocks) + 1}"
                )
                if blk:
                    data_blocks.append(blk)
            except Exception as exc:
                obs = {"error": str(exc)}

        if isinstance(obs, dict) and obs.get("status") == "approval_required":
            pending_approvals.append(obs)

        messages.append(AIMessage(f"Calling `{step.tool_name}` with `{step.arguments_json}`"))
        messages.append(
            HumanMessage(
                f"Tool result for `{step.tool_name}`:\n```json\n{_paginate_observation(obs)}\n```\n"
                "Continue with another tool call if needed, or leave tool_name null and provide final_answer."
            )
        )

    return _pending_fallback_msg(pending_approvals)


async def database(state: ChatState) -> dict:
    pending_approvals: list[dict] = []
    data_blocks: list[dict] = []
    profile_id = (state.get("db_profile_id") or "local").strip().lower() or "local"
    dry_run = bool(state.get("dry_run"))
    meta = state.get("db_profile_meta") or {}
    ro_note = (
        " (READ-ONLY LOCKED — explain that writes are blocked until unlocked in the header switcher)"
        if meta.get("policy") == "read_only_locked"
        else ""
    )
    dry_run_note = (
        "\n- DRY-RUN SIMULATION MODE IS ON: write tools return preview only without queueing or executing."
        if dry_run
        else ""
    )
    profile_banner = (
        f"\n\nActive MongoDB profile (enforced server-side — cannot be switched by tool args):\n"
        f"- profile_id: `{profile_id}`\n"
        f"- label: {meta.get('label') or profile_id}\n"
        f"- env: `{meta.get('env') or 'local'}`\n"
        f"- default_db: `{meta.get('default_db') or 'default'}`\n"
        f"- policy: `{meta.get('policy') or 'hitl_writes'}`{ro_note}{dry_run_note}"
    )
    try:
        listed = await list_tools("mongodb")
        allowed_tools = [t for t in listed if t["name"] not in BLOCKED_FOR_LLM]
        allowed_names = {t["name"] for t in allowed_tools}
        tool_docs = _format_tools(allowed_tools)
        convo = build_messages(state, prompts.DATABASE.format(tools=tool_docs) + profile_banner)
        llm = get_llm()
        ctx = {
            "profile_id": profile_id,
            "user_id": state.get("user_id") or "",
            "thread_id": state.get("thread_id") or "",
            "dry_run": dry_run,
        }

        answer = None
        if DB_NATIVE_TOOL_CALLING and hasattr(llm, "bind_tools"):
            try:
                answer, _ = await _run_native_loop(
                    llm, convo, allowed_tools, allowed_names, ctx, pending_approvals, data_blocks
                )
            except (NotImplementedError, AttributeError, TypeError) as exc:
                logger.info("Native tool calling unavailable; falling back to structured loop", extra={"error": str(exc)})
                pending_approvals.clear()
                data_blocks.clear()
                answer = None

        if answer is None:
            answer = await _run_structured_loop(
                llm, convo, allowed_tools, allowed_names, ctx, pending_approvals, data_blocks
            )

        return {
            "messages": [AIMessage(answer)],
            "pending_approvals": pending_approvals,
            "data_blocks": data_blocks,
        }
    except Exception as error:
        logger.exception("Database MCP failed")
        return {
            "messages": [AIMessage(f"Could not access MongoDB via MCP: {error}")],
            "pending_approvals": pending_approvals,
            "data_blocks": data_blocks,
        }
