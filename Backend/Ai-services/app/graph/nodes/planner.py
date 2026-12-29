"""Multi-step LangGraph Plan-and-Execute nodes: planner, step_executor, verifier, synthesizer.

Enforces:
- Bounded DAG capped at MAX_PLAN_STEPS (default 8) with cycle/duplicate removal.
- Typed scratchpad passing outputs between steps without bloating chat history.
- Mid-plan pause when any step emits `pending_approvals` (`status: "approval_required"`).
- Clean resume after human approval (`plan_resume=True`).
- Loop detection on repeated (tool, goal) signatures.
"""
from typing import Any, Literal

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage
from pydantic import BaseModel, Field

from app.config import MAX_PLAN_STEPS
from app.graph import prompts
from app.graph.context import build_messages
from app.graph.nodes.calculate import calculate
from app.graph.nodes.chat import chat
from app.graph.nodes.database import database
from app.graph.nodes.document import document
from app.graph.nodes.image import image
from app.graph.nodes.retrieve import retrieve
from app.graph.nodes.sql_worker import sql_worker
from app.graph.state import ChatState
from app.llm import get_llm
from app.logging_utils import get_logger

logger = get_logger("node.planner")

StepTool = Literal["database", "sql", "retrieve", "calculate", "document", "image", "chat"]

STEP_WORKERS = {
    "database": database,
    "sql": sql_worker,
    "retrieve": retrieve,
    "calculate": calculate,
    "document": document,
    "image": image,
    "chat": chat,
}


class PlannedStep(BaseModel):
    id: str = Field(default="", description="Short ID such as s1, s2, s3")
    tool: StepTool
    goal: str = Field(min_length=3, max_length=300)
    depends_on: list[str] = Field(default_factory=list)


class ExecutionPlan(BaseModel):
    steps: list[PlannedStep] = Field(default_factory=list)


def _emit(event: str, data: dict[str, Any]) -> None:
    """Emit a live custom SSE event if running inside a LangGraph stream."""
    try:
        from langgraph.config import get_stream_writer

        writer = get_stream_writer()
        if writer:
            writer({"event": event, "data": data})
    except Exception:
        # Outside streaming context (e.g., direct unit tests)
        pass


def _sanitize_plan(raw_steps: list[PlannedStep], max_steps: int = MAX_PLAN_STEPS) -> list[dict[str, Any]]:
    """Normalize IDs, drop duplicate (tool, goal) steps, strip forward/cyclic deps, enforce cap."""
    cleaned: list[dict[str, Any]] = []
    seen_sigs: set[tuple[str, str]] = set()
    id_map: dict[str, str] = {}
    valid_ids: list[str] = []

    for idx, step in enumerate(raw_steps[: max(1, max_steps)], 1):
        tool = step.tool if step.tool in STEP_WORKERS else "chat"
        goal = (step.goal or "").strip()
        if not goal:
            continue
        sig = (tool, goal.lower())
        if sig in seen_sigs:
            continue
        seen_sigs.add(sig)
        new_id = f"s{len(cleaned) + 1}"
        if step.id:
            id_map[step.id.strip()] = new_id
        # Only keep dependencies referencing EARLIER accepted steps (guarantees acyclic DAG)
        deps = []
        for d in step.depends_on or []:
            mapped = id_map.get(str(d).strip())
            if mapped and mapped in valid_ids and mapped not in deps:
                deps.append(mapped)
        cleaned.append(
            {
                "id": new_id,
                "tool": tool,
                "goal": goal,
                "depends_on": deps,
                "status": "pending",
                "summary": "",
            }
        )
        valid_ids.append(new_id)
    return cleaned


def _next_runnable_index(plan: list[dict[str, Any]]) -> int | None:
    completed_ids = {s["id"] for s in plan if s.get("status") == "completed"}
    for idx, step in enumerate(plan):
        if step.get("status") != "pending":
            continue
        deps = step.get("depends_on") or []
        if all(d in completed_ids for d in deps):
            return idx
    return None


def _format_scratchpad(scratchpad: list[dict[str, Any]]) -> str:
    if not scratchpad:
        return "(none yet)"
    lines = []
    for entry in scratchpad:
        line = f"- [{entry['step_id']} · {entry['tool']} · {entry['status']}] {entry['goal']}\n  Output: {str(entry.get('summary') or '')[:1500]}"
        if entry.get("artifact_ref"):
            line += f"\n  Artifact: {entry['artifact_ref']}"
        lines.append(line)
    return "\n".join(lines)


async def planner(state: ChatState) -> dict:
    names = ", ".join(f["name"] for f in state.get("files", [])) or "none"
    db_meta = state.get("db_profile_meta") or {}
    db_desc = f"{db_meta.get('profile_id', 'local')} ({db_meta.get('env', 'local')})"
    last = str(state["messages"][-1].text)

    try:
        plan_obj = await get_llm().with_structured_output(ExecutionPlan).ainvoke(
            [
                SystemMessage(prompts.PLANNER.format(max_steps=MAX_PLAN_STEPS, files=names, db_profile=db_desc)),
                HumanMessage(last),
            ]
        )
        steps = _sanitize_plan(plan_obj.steps, MAX_PLAN_STEPS)
    except Exception:
        logger.exception("Planner LLM failed; falling back to single chat step")
        steps = []

    if not steps:
        steps = [
            {
                "id": "s1",
                "tool": "chat",
                "goal": last[:300],
                "depends_on": [],
                "status": "pending",
                "summary": "",
            }
        ]

    _emit("plan_created", {"steps": steps})
    return {
        "plan": steps,
        "current_step_index": 0,
        "scratchpad": [],
        "plan_paused": False,
        "plan_resume": False,
        "plan_budget_used": 0,
    }


async def step_executor(state: ChatState) -> dict:
    plan = [dict(s) for s in (state.get("plan") or [])]
    scratchpad = list(state.get("scratchpad") or [])
    sources = list(state.get("sources") or [])
    pending_approvals = list(state.get("pending_approvals") or [])
    data_blocks = list(state.get("data_blocks") or [])
    artifact = state.get("artifact")
    budget_used = int(state.get("plan_budget_used") or 0)

    # If resuming after HITL approval, mark waiting_hitl step(s) resolved in place (avoids false loop detection)
    if state.get("plan_resume"):
        pending_approvals = []
        outcome = (state.get("approval_outcome") or "Human approval handled.").strip()
        is_rejected = any(tok in outcome.lower() for tok in ("reject", "denied", "cancel", "decline"))
        resolved_status = "failed" if is_rejected else "completed"
        for step in plan:
            if step.get("status") == "waiting_hitl":
                step["status"] = resolved_status
                step["summary"] = f"HITL {'rejected' if is_rejected else 'resolved'}: {outcome}"
                existing_idx = next(
                    (i for i, e in enumerate(scratchpad) if e.get("step_id") == step["id"]),
                    None,
                )
                resolved_entry = {
                    "step_id": step["id"],
                    "tool": step["tool"],
                    "goal": step["goal"],
                    "status": resolved_status,
                    "summary": step["summary"],
                }
                if existing_idx is not None:
                    scratchpad[existing_idx] = resolved_entry
                else:
                    scratchpad.append(resolved_entry)
                _emit(
                    "step_completed" if not is_rejected else "step_failed",
                    {"step_id": step["id"], "tool": step["tool"], "summary": step["summary"]},
                )

    next_idx = _next_runnable_index(plan)
    if next_idx is None:
        return {
            "plan": plan,
            "scratchpad": scratchpad,
            "pending_approvals": pending_approvals,
            "approval_outcome": "",
            "plan_resume": False,
            "plan_paused": False,
        }

    step = plan[next_idx]
    step["status"] = "running"
    _emit(
        "step_started",
        {
            "step_id": step["id"],
            "tool": step["tool"],
            "goal": step["goal"],
            "index": next_idx,
            "total": len(plan),
        },
    )

    # Reconstruct retrieved context from earlier retrieve steps without bloating raw messages
    accumulated_context = "\n\n".join(
        str(e.get("context_text") or "")
        for e in scratchpad
        if e.get("tool") == "retrieve" and e.get("context_text")
    ).strip()

    step_prompt = (
        f"Multi-step plan task [{step['id']}]: {step['goal']}\n\n"
        f"Prior step outputs (use these exact facts/numbers/citations):\n{_format_scratchpad(scratchpad)}"
    )
    step_state: dict[str, Any] = {
        **state,
        "messages": [HumanMessage(step_prompt)],
        "context": accumulated_context,
        "query": step["goal"],
        "file_mode": "search" if step["tool"] == "retrieve" else "none",
    }

    worker = STEP_WORKERS.get(step["tool"], chat)
    plan_paused = False
    try:
        update = await worker(step_state)
        step_text = ""
        if update.get("messages"):
            step_text = str(update["messages"][-1].text or "").strip()

        new_sources = update.get("sources") or []
        if new_sources:
            existing_keys = {(s.get("file_id"), s.get("page"), s.get("line_start")) for s in sources}
            for s in new_sources:
                key = (s.get("file_id"), s.get("page"), s.get("line_start"))
                if key not in existing_keys:
                    sources.append(s)
                    existing_keys.add(key)

        new_artifact = update.get("artifact")
        if new_artifact:
            artifact = new_artifact

        new_blocks = update.get("data_blocks") or []
        if new_blocks:
            for b in new_blocks:
                data_blocks.append({**b, "id": f"db_{len(data_blocks) + 1}"})

        new_approvals = update.get("pending_approvals") or []
        if new_approvals:
            pending_approvals.extend(new_approvals)
            step["status"] = "waiting_hitl"
            step["summary"] = step_text[:280] or "Waiting for human approval."
            plan_paused = True
            _emit(
                "step_waiting_hitl",
                {
                    "step_id": step["id"],
                    "tool": step["tool"],
                    "approval_ids": [a.get("approval_id") for a in new_approvals if a.get("approval_id")],
                    "message": step["summary"],
                },
            )
            scratchpad.append(
                {
                    "step_id": step["id"],
                    "tool": step["tool"],
                    "goal": step["goal"],
                    "status": "waiting_hitl",
                    "summary": step_text,
                    "approval_ids": [a.get("approval_id") for a in new_approvals if a.get("approval_id")],
                }
            )
        else:
            step["status"] = "completed"
            summary_text = (
                step_text
                or (f"Retrieved {len(new_sources)} source snippet(s)." if step["tool"] == "retrieve" else "Completed.")
            )
            step["summary"] = summary_text[:280]
            scratchpad.append(
                {
                    "step_id": step["id"],
                    "tool": step["tool"],
                    "goal": step["goal"],
                    "status": "completed",
                    "summary": summary_text,
                    "context_text": update.get("context", "") if step["tool"] == "retrieve" else "",
                    "sources_count": len(new_sources),
                    "artifact_ref": new_artifact.get("title") if isinstance(new_artifact, dict) else None,
                }
            )
            _emit(
                "step_completed",
                {
                    "step_id": step["id"],
                    "tool": step["tool"],
                    "summary": step["summary"],
                    "sources_count": len(new_sources),
                    "has_artifact": bool(new_artifact),
                },
            )
    except Exception as exc:
        logger.exception("Plan step failed", extra={"step_id": step["id"], "tool": step["tool"]})
        err_msg = str(exc) or "Step failed."
        step["status"] = "failed"
        step["summary"] = err_msg[:280]
        scratchpad.append(
            {
                "step_id": step["id"],
                "tool": step["tool"],
                "goal": step["goal"],
                "status": "failed",
                "summary": f"ERROR: {err_msg}",
            }
        )
        _emit("step_failed", {"step_id": step["id"], "tool": step["tool"], "error": err_msg[:280]})

    return {
        "plan": plan,
        "current_step_index": next_idx,
        "scratchpad": scratchpad,
        "sources": sources,
        "artifact": artifact,
        "pending_approvals": pending_approvals,
        "data_blocks": data_blocks,
        "plan_paused": plan_paused,
        "plan_resume": False,
        "approval_outcome": "",
        "plan_budget_used": budget_used + 1,
    }


def verifier(state: ChatState) -> str:
    """Route after step_executor: continue loop, pause on HITL, or synthesize."""
    if state.get("plan_paused"):
        return "synthesizer"
    if int(state.get("plan_budget_used") or 0) >= MAX_PLAN_STEPS:
        return "synthesizer"

    # Loop detection: abort if same (tool, goal) ran more than once
    seen: dict[tuple[str, str], int] = {}
    for entry in state.get("scratchpad") or []:
        sig = (str(entry.get("tool") or ""), str(entry.get("goal") or "").strip().lower())
        seen[sig] = seen.get(sig, 0) + 1
        if seen[sig] > 1:
            logger.warning("Planner loop detected; stopping early", extra={"tool": sig[0]})
            return "synthesizer"

    plan = state.get("plan") or []
    return "step_executor" if _next_runnable_index(plan) is not None else "synthesizer"


async def synthesizer(state: ChatState) -> dict:
    plan = state.get("plan") or []
    scratchpad = state.get("scratchpad") or []

    if state.get("plan_paused"):
        done_lines = [
            f"- ✅ **{s['id']} ({s['tool']})**: {s.get('summary') or s['goal']}"
            for s in plan
            if s.get("status") == "completed"
        ]
        waiting_lines = [
            f"- ⏸️ **{s['id']} ({s['tool']})**: {s['goal']} — *waiting for HITL approval*"
            for s in plan
            if s.get("status") == "waiting_hitl"
        ]
        pending_lines = [
            f"- ⏳ **{s['id']} ({s['tool']})**: {s['goal']} — *queued*"
            for s in plan
            if s.get("status") == "pending"
        ]
        msg_parts = ["**Multi-step plan paused for Human-in-the-Loop approval.**"]
        if done_lines:
            msg_parts.append("**Completed steps:**\n" + "\n".join(done_lines))
        if waiting_lines:
            msg_parts.append("**Waiting for approval:**\n" + "\n".join(waiting_lines))
        if pending_lines:
            msg_parts.append("**Queued (not executed yet):**\n" + "\n".join(pending_lines))
        msg_parts.append(
            "Review the approval card below. After approving or rejecting, click **Resume Plan** to finish the remaining steps."
        )
        return {"messages": [AIMessage("\n\n".join(msg_parts))]}

    # Combine scratchpad into one crisp final response
    if len(scratchpad) == 1 and scratchpad[0].get("status") == "completed":
        single = str(scratchpad[0].get("summary") or "").strip()
        if single:
            return {"messages": [AIMessage(single)]}

    brief = _format_scratchpad(scratchpad)
    human_msgs = [m for m in (state.get("messages") or []) if getattr(m, "type", "") == "human"]
    user_req = str(human_msgs[-1].text) if human_msgs else ""
    try:
        reply = await get_llm().ainvoke(
            build_messages(
                {**state, "context": ""},
                prompts.SYNTHESIZER,
            )
            + [
                HumanMessage(
                    f"Original request:\n{user_req}\n\n"
                    f"Executed step scratchpad:\n{brief}\n\n"
                    "Write the cohesive final Markdown answer."
                )
            ]
        )
        text = str(reply.text or "").strip() or brief
    except Exception:
        logger.exception("Synthesizer failed; returning scratchpad summary")
        text = f"Completed {len(scratchpad)} steps:\n\n{brief}"

    return {"messages": [AIMessage(text)]}
