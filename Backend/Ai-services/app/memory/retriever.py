"""Hybrid Long-Term Memory retriever (similarity + recency + confidence, pinned-first, token-capped)."""
import math
import time
from typing import Any

from app.memory import store

SIM_WEIGHT = 0.55
RECENCY_WEIGHT = 0.25
CONF_WEIGHT = 0.20
DEFAULT_TOKEN_BUDGET = 700
CHARS_PER_TOKEN = 4
HALF_LIFE_DAYS = 30.0


def _recency_score(updated_ts: float | None, now_ts: float) -> float:
    if not updated_ts:
        return 0.5
    age_days = max(0.0, (now_ts - float(updated_ts)) / 86400.0)
    return math.exp(-age_days / HALF_LIFE_DAYS)


def score_memory(hit: dict[str, Any], now_ts: float | None = None) -> float:
    now = now_ts if now_ts is not None else time.time()
    sim = max(0.0, min(1.0, float(hit.get("similarity", 0.0))))
    rec = _recency_score(hit.get("updated_ts"), now)
    conf = max(0.0, min(1.0, float(hit.get("confidence", 0.7))))
    return round(SIM_WEIGHT * sim + RECENCY_WEIGHT * rec + CONF_WEIGHT * conf, 4)


def retrieve_memories(
    *,
    user_id: str,
    query: str,
    scopes: list[str] | None = None,
    pinned_memories: list[dict[str, Any]] | None = None,
    local_only_candidates: list[dict[str, Any]] | None = None,
    include_local_only: bool = False,
    k: int = 8,
    max_tokens: int = DEFAULT_TOKEN_BUDGET,
) -> list[dict[str, Any]]:
    """Return ranked, deduplicated memories capped at `max_tokens`."""
    now = time.time()
    char_budget = max(200, int(max_tokens) * CHARS_PER_TOKEN)
    chosen: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    used_chars = 0

    def try_add(item: dict[str, Any], *, pinned: bool = False) -> bool:
        nonlocal used_chars
        mid = str(item.get("memory_id") or "")
        if not mid or mid in seen_ids:
            return False
        if item.get("sensitivity") == "local_only" and not include_local_only:
            return False
        content = str(item.get("content") or "").strip()
        if not content:
            return False
        if used_chars + len(content) > char_budget and chosen:
            return False
        seen_ids.add(mid)
        used_chars += len(content)
        chosen.append(
            {
                "memory_id": mid,
                "type": item.get("type", "semantic"),
                "content": content,
                "scope": item.get("scope", "global"),
                "sensitivity": item.get("sensitivity", "standard"),
                "pinned": pinned or bool(item.get("pinned")),
                "score": 1.0 if pinned else score_memory(item, now),
                "similarity": float(item.get("similarity", 0.0)),
            }
        )
        return True

    # 1. Pinned memories first
    for pm in pinned_memories or []:
        try_add(pm, pinned=True)

    # 2. Vector hits for standard memories
    vector_hits = store.search_memories(
        user_id=user_id,
        query=query,
        scopes=scopes,
        k=max(k * 2, 10),
        include_local_only=False,
    )

    # 3. Lexical fallback for local_only memories when allowed (never sent to cloud embeddings)
    extra_hits: list[dict[str, Any]] = []
    if include_local_only and local_only_candidates:
        q_tokens = {tok for tok in query.lower().split() if len(tok) > 2}
        for lm in local_only_candidates:
            c_tokens = set(str(lm.get("content", "")).lower().split())
            overlap = (len(q_tokens & c_tokens) / max(1, len(q_tokens))) if q_tokens else 0.0
            if overlap > 0:
                extra_hits.append({**lm, "similarity": round(overlap, 4)})

    ranked = sorted(
        [*vector_hits, *extra_hits],
        key=lambda h: score_memory(h, now),
        reverse=True,
    )
    for hit in ranked:
        if len(chosen) >= k + len(pinned_memories or []):
            break
        try_add(hit)

    return chosen
