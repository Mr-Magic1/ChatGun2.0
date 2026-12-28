"""Deduplication and conflict resolution for Long-Term Memory."""
from typing import Literal

from langchain_core.messages import HumanMessage, SystemMessage
from pydantic import BaseModel

from app.llm import get_llm
from app.logging_utils import get_logger

logger = get_logger("memory.resolver")

DEDUP_SIMILARITY = 0.88
CONFLICT_SIMILARITY = 0.70

JUDGE_PROMPT = """Compare a NEW memory candidate against an EXISTING memory.
Choose exactly one action:
- skip_duplicate: they mean the same thing (keep existing)
- supersede: the new memory updates/replaces/contradicts the existing memory
- merge: combine both into one concise sentence in merged_content
- add_new: they are distinct facts worth keeping separately"""


class ResolutionDecision(BaseModel):
    action: Literal["skip_duplicate", "supersede", "merge", "add_new"]
    merged_content: str = ""
    reason: str = ""


async def resolve_candidate(candidate: dict, existing_hits: list[dict]) -> dict:
    """Decide whether to add, skip duplicate, merge, or supersede an existing memory."""
    if not existing_hits:
        return {"action": "add_new", "target_memory_id": None, "content": candidate["content"]}

    same_scope_hits = [
        h for h in existing_hits
        if h.get("scope", "global") == candidate.get("scope", "global")
        and h.get("type", "semantic") == candidate.get("type", "semantic")
    ]
    top = (same_scope_hits or existing_hits)[0]
    sim = float(top.get("similarity", 0.0))
    target_id = top.get("memory_id")

    # Fast exact/normalized match shortcut
    if top.get("content", "").strip().lower() == candidate["content"].strip().lower():
        return {"action": "skip_duplicate", "target_memory_id": target_id, "similarity": sim}

    if sim >= DEDUP_SIMILARITY:
        return {"action": "skip_duplicate", "target_memory_id": target_id, "similarity": sim}

    if sim < CONFLICT_SIMILARITY:
        return {"action": "add_new", "target_memory_id": None, "content": candidate["content"], "similarity": sim}

    prompt = (
        f"Existing ({top.get('type')}): {top.get('content')}\n"
        f"New ({candidate.get('type')}): {candidate['content']}"
    )
    try:
        decision = await get_llm().with_structured_output(ResolutionDecision).ainvoke(
            [SystemMessage(JUDGE_PROMPT), HumanMessage(prompt)]
        )
        return {
            "action": decision.action,
            "target_memory_id": target_id if decision.action != "add_new" else None,
            "content": (decision.merged_content.strip() or candidate["content"])
            if decision.action == "merge"
            else candidate["content"],
            "similarity": sim,
            "reason": decision.reason,
        }
    except Exception:
        logger.warning("LTM resolver judge failed; defaulting to add_new")
        return {"action": "add_new", "target_memory_id": None, "content": candidate["content"], "similarity": sim}
