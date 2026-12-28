"""Deterministic parser for explicit LTM commands and DB-correction hints."""
import re

_REMEMBER_PATTERNS = [
    re.compile(
        r"^(?:please\s+)?(?:always\s+)?remember\s+(?:that|this)\s*[:,\-]?\s+(.+)$",
        re.IGNORECASE | re.DOTALL,
    ),
    re.compile(
        r"^(?:please\s+)?remember\s*:\s*(.+)$",
        re.IGNORECASE | re.DOTALL,
    ),
    re.compile(
        r"^(?:please\s+)?save\s+(?:this\s+)?to\s+(?:long[\s-]term\s+)?memory\s*[:,\-]?\s+(.+)$",
        re.IGNORECASE | re.DOTALL,
    ),
    re.compile(
        r"^(?:please\s+)?keep\s+in\s+mind\s+(?:that\s+)?[:,\-]?\s+(.+)$",
        re.IGNORECASE | re.DOTALL,
    ),
    re.compile(
        r"^(?:please\s+)?don'?t\s+forget\s+(?:that\s+)?[:,\-]?\s+(.+)$",
        re.IGNORECASE | re.DOTALL,
    ),
]

_FORGET_PATTERNS = [
    re.compile(
        r"^(?:please\s+)?forget\s+(?:about\s+|that\s+|my\s+memor(?:y|ies)\s+(?:about|of|for)\s+)?(.+)$",
        re.IGNORECASE | re.DOTALL,
    ),
    re.compile(
        r"^(?:please\s+)?delete\s+(?:the\s+|my\s+)?memor(?:y|ies)(?:\s+(?:about|of|for|matching))?\s+(.+)$",
        re.IGNORECASE | re.DOTALL,
    ),
    re.compile(
        r"^(?:please\s+)?remove\s+(?:from\s+memory|the\s+memory(?:\s+(?:about|of|for))?)\s+(.+)$",
        re.IGNORECASE | re.DOTALL,
    ),
]

_GLOSSARY_HINT = re.compile(
    r"\b(?:means|defined\s+as|refers\s+to|collection|field|column|status|schema|query|filter|table|mongo|atlas|aggregate)\b",
    re.IGNORECASE,
)
_PROCEDURAL_HINT = re.compile(
    r"^(?:always|never|before|after|when\s+querying|when\s+writing|first\s+check)\b",
    re.IGNORECASE,
)
_CORRECTION_HINT = re.compile(
    r"(?:^\s*(?:no|nope|actually|wrong|correction)\b|\b(?:instead|not\s+[`'\"\w]+|means\s+|should\s+be|lives?\s+in)\b)",
    re.IGNORECASE,
)


def parse_memory_command(text: str) -> dict | None:
    """Return {'action': 'remember'|'forget', ...} for explicit memory commands, else None."""
    raw = str(text or "").strip()
    if len(raw) < 6 or len(raw) > 2500:
        return None
    # Skip obvious recall questions like "remember what I told you?"
    if raw.endswith("?") and re.match(r"^(?:do\s+you\s+)?remember\s+(?:what|when|if|how|who|where)\b", raw, re.IGNORECASE):
        return None

    for pattern in _REMEMBER_PATTERNS:
        m = pattern.match(raw)
        if m:
            content = m.group(1).strip().strip('"').strip()
            if len(content) >= 3 and not content.endswith("?"):
                return {"action": "remember", "content": content[:2000]}

    for pattern in _FORGET_PATTERNS:
        m = pattern.match(raw)
        if m:
            query = re.sub(r"^(?:my|the|a|an)\s+", "", m.group(1).strip().rstrip(".!").strip(), flags=re.IGNORECASE)
            if len(query) >= 2:
                return {"action": "forget", "query": query[:300]}

    return None


def infer_memory_metadata(content: str, db_profile_id: str = "local") -> tuple[str, str]:
    """Infer (type, scope) for an explicit remembered statement."""
    text = str(content or "").strip()
    profile = (db_profile_id or "local").strip().lower() or "local"
    if _PROCEDURAL_HINT.search(text):
        mem_type = "procedural"
    elif _GLOSSARY_HINT.search(text):
        mem_type = "glossary"
    else:
        mem_type = "semantic"

    scope = f"db_profile:{profile}" if mem_type == "glossary" and _GLOSSARY_HINT.search(text) else "global"
    return mem_type, scope


def is_db_correction(
    user_message: str,
    previous_assistant_message: str = "",
    intent: str = "",
) -> bool:
    """Heuristic detecting turns where a user corrects a DB definition or query."""
    if not user_message:
        return False
    if intent == "database" and _CORRECTION_HINT.search(user_message):
        return True
    if _GLOSSARY_HINT.search(user_message) and _CORRECTION_HINT.search(user_message):
        return True
    if previous_assistant_message and _GLOSSARY_HINT.search(previous_assistant_message) and _CORRECTION_HINT.search(user_message):
        return True
    return False
