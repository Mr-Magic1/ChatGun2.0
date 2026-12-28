"""Structured Long-Term Memory candidate extractor with secret filtering."""
from typing import Literal

from langchain_core.messages import HumanMessage, SystemMessage
from pydantic import BaseModel, Field

from app.llm import get_llm
from app.logging_utils import get_logger
from app.memory.commands import is_db_correction
from app.memory.scrubber import detect_secret

logger = get_logger("memory.extractor")

MemoryType = Literal["semantic", "glossary", "episodic", "procedural"]

EXTRACTOR_PROMPT = """You extract durable Long-Term Memories from one ChatGun conversation turn.
Extract ONLY facts worth remembering across future conversations:
- semantic: stable user facts, goals, formatting/currency/language preferences
- glossary: database/domain definitions ("active user means lastLogin within 30 days", "orders live in sales_orders")
- episodic: major completed deliverables or decisions (reports created, migrations decided)
- procedural: recurring workflow rules ("check schema before aggregating unknown collections")

Special priority — DB query corrections:
- If the user corrects a database definition, field name, status value, filter, or collection name
  (e.g. "no, active users means `status: 'verified'`", "revenue excludes refunded orders"),
  ALWAYS extract it as type="glossary", scope="db_profile:<active_profile>", confidence between 0.85 and 0.95.

Rules:
- Return an empty list for greetings, small talk, temporary debugging noise, or one-off questions.
- NEVER extract passwords, API keys, tokens, MongoDB URIs, or secrets.
- Write each memory as one crisp standalone sentence (max 240 chars).
- Use scope="global" unless the fact applies strictly to the active DB profile (`db_profile:<id>`).
- Set confidence between 0.5 and 1.0."""


class MemoryCandidate(BaseModel):
    type: MemoryType
    content: str = Field(min_length=4, max_length=280)
    tags: list[str] = Field(default_factory=list)
    scope: str = "global"
    confidence: float = Field(default=0.75, ge=0.0, le=1.0)
    sensitivity: Literal["standard", "local_only"] = "standard"


class ExtractedMemories(BaseModel):
    memories: list[MemoryCandidate] = Field(default_factory=list)


async def extract_candidates(
    *,
    user_message: str,
    assistant_message: str,
    db_profile_id: str = "local",
    previous_assistant_message: str = "",
    intent: str = "",
    max_candidates: int = 4,
) -> dict:
    """Extract and secret-scrub durable memory candidates from a turn."""
    if len((user_message or "").strip()) < 8:
        return {"candidates": [], "rejected_secrets": 0}

    correction_hint = is_db_correction(user_message, previous_assistant_message, intent)
    sections = [
        f"Active DB profile: {db_profile_id}",
        f"Turn intent: {intent or 'chat'}",
    ]
    if correction_hint:
        sections.append(
            f"Note: This turn likely corrects a database definition/query — capture any domain glossary rule scoped to db_profile:{db_profile_id}."
        )
    if previous_assistant_message:
        sections.append(f"Previous assistant message:\n{previous_assistant_message[:1200]}")
    sections.append(f"User:\n{user_message[:2500]}")
    sections.append(f"Assistant:\n{(assistant_message or '')[:2500]}")
    prompt = "\n\n".join(sections)
    try:
        result = await get_llm().with_structured_output(ExtractedMemories).ainvoke(
            [SystemMessage(EXTRACTOR_PROMPT), HumanMessage(prompt)]
        )
    except Exception:
        logger.exception("LTM candidate extraction failed")
        return {"candidates": [], "rejected_secrets": 0}

    accepted = []
    rejected_secrets = 0
    for cand in result.memories[:max_candidates]:
        text = cand.content.strip()
        rule = detect_secret(text)
        if rule:
            rejected_secrets += 1
            logger.warning("Blocked secret from LTM extraction", extra={"rule": rule})
            continue
        scope = cand.scope.strip() or "global"
        if scope not in {"global"} and not scope.startswith("db_profile:") and not scope.startswith("thread:"):
            scope = "global"
        accepted.append(
            {
                "type": cand.type,
                "content": text,
                "tags": [t.strip().lower()[:32] for t in cand.tags[:6] if t.strip()],
                "scope": scope,
                "confidence": round(float(cand.confidence), 2),
                "sensitivity": cand.sensitivity,
            }
        )
    return {"candidates": accepted, "rejected_secrets": rejected_secrets}
