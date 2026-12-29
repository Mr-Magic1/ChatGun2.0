from langchain_core.messages import SystemMessage

from app.graph import prompts
from app.graph.state import ChatState


def format_memories_block(memories: list[dict] | None, *, allow_local_only: bool = False) -> str:
    """Format retrieved LTM items for prompt injection, enforcing local_only isolation."""
    if not memories:
        return ""
    lines = []
    for item in memories:
        if item.get("sensitivity") == "local_only" and not allow_local_only:
            continue
        content = str(item.get("content") or "").replace("</long_term_memory>", "").strip()
        if not content:
            continue
        meta_bits = [str(item.get("type") or "semantic")]
        scope = str(item.get("scope") or "global")
        if scope != "global":
            meta_bits.append(scope)
        if item.get("pinned"):
            meta_bits.append("pinned")
        lines.append(f"- [{' | '.join(meta_bits)}] {content}")
    return "\n".join(lines)


def wrap_untrusted(tag: str, text: str) -> str:
    """Neutralize closing tags in untrusted RAG/web/MCP payloads to reduce prompt injection."""
    clean_tag = "".join(c for c in str(tag or "untrusted_data") if c.isalnum() or c == "_") or "untrusted_data"
    escaped = str(text or "").replace(f"</{clean_tag}>", f"<\\/{clean_tag}>")
    return f"<{clean_tag}>\n{escaped}\n</{clean_tag}>"


def build_messages(state: ChatState, system_prompt: str) -> list:
    """System prompt + summary + long-term memory + retrieved PDF text + recent messages."""
    parts = [system_prompt]
    if state.get("summary"):
        parts.append(f"Summary of earlier conversation:\n{state['summary']}")
    if not state.get("incognito"):
        ltm_block = format_memories_block(
            state.get("memories_used"),
            allow_local_only=bool(state.get("allow_local_only_memories")),
        )
        if ltm_block:
            parts.append(prompts.LONG_TERM_MEMORY.format(memories=ltm_block))
    if state.get("context"):
        safe_ctx = str(state["context"]).replace("</excerpts>", "<\\/excerpts>")
        parts.append(prompts.WITH_CONTEXT.format(context=safe_ctx))
    elif state.get("file_mode", "none") != "none" and not state.get("files"):
        parts.append(prompts.NO_FILES)
    return [SystemMessage("\n\n".join(parts)), *state["messages"]]
