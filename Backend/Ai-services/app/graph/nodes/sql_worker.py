"""SQL / DuckDB worker node connected to Backend/sql-mcp-server via the persistent MCP pool."""
import json
from typing import Any

from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
from pydantic import BaseModel, Field

from app.config import DB_NATIVE_TOOL_CALLING
from app.graph.context import build_messages
from app.graph.state import ChatState
from app.llm import get_llm
from app.logging_utils import get_logger, get_request_id
from app.mcp_client import call_tool, list_tools
from app.utils.data_blocks import extract_data_block

logger = get_logger("node.sql")

MAX_STEPS = 5
BLOCKED_FOR_LLM = frozenset(
    {
        "register_sql_profile",
        "remove_sql_profile",
        "execute_approved_sql_write",
        "rollback_approved_sql_write",
    }
)
SERVER_INJECTED = frozenset({"user_id", "thread_id", "correlation_id", "dry_run"})

SQL_SYSTEM_PROMPT = """You are ChatGun's DuckDB & SQL assistant connected via MCP.
- Uploaded CSV/Excel files are registered automatically as tables in the `duckdb` profile.
- Read-only queries (`list_sql_tables`, `describe_sql_table`, `query_sql_read_only`, `query_data_file`) execute immediately (`AUTO`).
- Write/DDL queries (`execute_sql_write`) require Human-in-the-Loop approval (`HITL` / `CRITICAL`).
- Always inspect available tables/schema first if unsure of exact table or column names.
- NEVER claim a write succeeded when a tool returns `status: "approval_required"`.

Available SQL MCP tools:
{tools}"""


class SqlStep(BaseModel):
    tool_name: str | None = None
    arguments_json: str = "{}"
    final_answer: str = ""


def _format_tools(tools: list[dict[str, Any]]) -> str:
    return "\n".join(
        f"- `{t['name']}`: {t.get('description') or ''}" for t in tools
    )


def _to_specs(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    specs = []
    for t in tools:
        schema = t.get("input_schema") or {}
        props = {
            k: {"type": v.get("type", "string") if isinstance(v.get("type"), str) else "string", "description": str(v.get("description") or "")[:250]}
            for k, v in (schema.get("properties") or {}).items()
            if k not in SERVER_INJECTED and isinstance(v, dict)
        }
        req = [r for r in (schema.get("required") or []) if r in props]
        specs.append(
            {
                "type": "function",
                "function": {
                    "name": t["name"],
                    "description": str(t.get("description") or "")[:400],
                    "parameters": {"type": "object", "properties": props, "required": req},
                },
            }
        )
    return specs


async def sql_worker(state: ChatState) -> dict:
    pending_approvals: list[dict] = []
    data_blocks: list[dict] = []
    dry_run = bool(state.get("dry_run"))
    try:
        listed = await list_tools("sql")
        allowed = [t for t in listed if t["name"] not in BLOCKED_FOR_LLM]
        allowed_names = {t["name"] for t in allowed}
        convo = build_messages(state, SQL_SYSTEM_PROMPT.format(tools=_format_tools(allowed)))
        llm = get_llm()

        def inject(tname: str, raw: dict) -> dict:
            tdef = next((t for t in allowed if t["name"] == tname), None)
            props = (tdef or {}).get("input_schema", {}).get("properties", {})
            args = dict(raw or {})
            if "user_id" in props:
                args["user_id"] = state.get("user_id") or ""
            if "thread_id" in props:
                args["thread_id"] = state.get("thread_id") or ""
            if "correlation_id" in props:
                args["correlation_id"] = get_request_id()
            if "dry_run" in props:
                args["dry_run"] = dry_run
            return args

        bound = None
        if DB_NATIVE_TOOL_CALLING and hasattr(llm, "bind_tools"):
            try:
                bound = llm.bind_tools(_to_specs(allowed))
            except Exception:
                logger.warning("bind_tools unavailable on SQL worker; falling back to structured output")
                bound = None

        if bound is not None:
            msgs = list(convo)
            for _ in range(MAX_STEPS):
                reply = await bound.ainvoke(msgs)
                calls = getattr(reply, "tool_calls", None) or []
                if not calls:
                    text = str(getattr(reply, "text", None) or getattr(reply, "content", "") or "Done.").strip()
                    return {"messages": [AIMessage(text)], "pending_approvals": pending_approvals, "data_blocks": data_blocks}
                msgs.append(reply)
                for tc in calls:
                    name = tc.get("name") or ""
                    if name not in allowed_names:
                        obs: Any = {"error": f"Tool '{name}' is not available."}
                    else:
                        try:
                            raw_args = tc.get("args") or {}
                            if not isinstance(raw_args, dict):
                                raise ValueError("Tool arguments must be an object.")
                            args = inject(name, raw_args)
                            obs = await call_tool(name, args, server="sql", timeout=60)
                            blk = extract_data_block(name, args, obs, profile_id=str(args.get("profile_id") or "duckdb"), source="duckdb", block_id=f"sql_{len(data_blocks) + 1}")
                            if blk:
                                data_blocks.append(blk)
                        except Exception as exc:
                            obs = {"error": str(exc)}
                    if isinstance(obs, dict) and obs.get("status") == "approval_required":
                        pending_approvals.append(obs)
                    msgs.append(ToolMessage(content=json.dumps(obs, ensure_ascii=False)[:5000], tool_call_id=tc.get("id") or name))
        else:
            planner = llm.with_structured_output(SqlStep)
            msgs = list(convo)
            for _ in range(MAX_STEPS):
                step = await planner.ainvoke(msgs)
                if not step.tool_name:
                    return {"messages": [AIMessage(step.final_answer or "Done.")], "pending_approvals": pending_approvals, "data_blocks": data_blocks}
                if step.tool_name not in allowed_names:
                    obs = {"error": f"Tool '{step.tool_name}' is not available."}
                else:
                    try:
                        raw = json.loads(step.arguments_json or "{}")
                        if not isinstance(raw, dict):
                            raise ValueError("arguments_json must be a JSON object.")
                        args = inject(step.tool_name, raw)
                        obs = await call_tool(step.tool_name, args, server="sql", timeout=60)
                        blk = extract_data_block(step.tool_name, args, obs, profile_id=str(args.get("profile_id") or "duckdb"), source="duckdb", block_id=f"sql_{len(data_blocks) + 1}")
                        if blk:
                            data_blocks.append(blk)
                    except Exception as exc:
                        obs = {"error": str(exc)}
                if isinstance(obs, dict) and obs.get("status") == "approval_required":
                    pending_approvals.append(obs)
                msgs.append(AIMessage(f"Calling `{step.tool_name}`"))
                msgs.append(HumanMessage(f"Result:\n```json\n{json.dumps(obs, ensure_ascii=False)[:5000]}\n```"))

        fallback_msg = (
            f"Queued {len(pending_approvals)} SQL approval request(s). Review and approve them in the Approvals inbox."
            if pending_approvals
            else "Completed SQL inspection steps."
        )
        return {"messages": [AIMessage(fallback_msg)], "pending_approvals": pending_approvals, "data_blocks": data_blocks}
    except Exception as exc:
        logger.exception("SQL MCP failed")
        return {"messages": [AIMessage(f"Could not access DuckDB/SQL MCP: {exc}")], "pending_approvals": pending_approvals, "data_blocks": data_blocks}
