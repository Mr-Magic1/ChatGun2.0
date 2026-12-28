"""Internal Long-Term Memory (LTM) vector, extraction, resolution & retrieval endpoints."""
import asyncio

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.memory import extractor, resolver, retriever, scrubber, store

router = APIRouter(prefix="/ltm")


class UpsertVectorRequest(BaseModel):
    user_id: str
    memory_id: str
    content: str = Field(min_length=1, max_length=2000)
    type: str = "semantic"
    scope: str = "global"
    sensitivity: str = "standard"
    pinned: bool = False
    confidence: float = 0.8
    updated_at: str | None = None


class SearchRequest(BaseModel):
    user_id: str
    query: str
    scopes: list[str] | None = None
    pinned_memories: list[dict] = Field(default_factory=list)
    local_only_candidates: list[dict] = Field(default_factory=list)
    include_local_only: bool = False
    k: int = 8
    max_tokens: int = 700


class ExtractRequest(BaseModel):
    user_id: str
    user_message: str
    assistant_message: str = ""
    db_profile_id: str = "local"
    previous_assistant_message: str = ""
    intent: str = ""


class ClearRequest(BaseModel):
    user_id: str
    scope: str | None = None


class ScrubRequest(BaseModel):
    text: str


@router.get("/health")
async def ltm_health():
    try:
        return await asyncio.to_thread(store.health)
    except Exception as exc:
        raise HTTPException(503, f"LTM vector store unavailable: {exc}")


@router.post("/scrub")
async def scrub_check(body: ScrubRequest):
    rule = scrubber.detect_secret(body.text)
    return {"contains_secret": rule is not None, "rule": rule}


@router.post("/vectors/upsert")
async def upsert_vector(body: UpsertVectorRequest):
    if scrubber.contains_secret(body.content):
        raise HTTPException(400, "Refused to store potential secret/credential in Long-Term Memory.")
    return await store.upsert_memory_async(
        user_id=body.user_id,
        memory_id=body.memory_id,
        content=body.content,
        mem_type=body.type,
        scope=body.scope,
        sensitivity=body.sensitivity,
        pinned=body.pinned,
        confidence=body.confidence,
        updated_at=body.updated_at,
    )


@router.delete("/vectors/{memory_id}")
async def delete_vector(memory_id: str, user_id: str):
    await store.delete_memory_async(user_id, memory_id)
    return {"success": True}


@router.post("/vectors/clear")
async def clear_vectors(body: ClearRequest):
    await store.clear_user_async(body.user_id, scope=body.scope)
    return {"success": True}


@router.post("/search")
async def search_ltm(body: SearchRequest):
    results = await asyncio.to_thread(
        retriever.retrieve_memories,
        user_id=body.user_id,
        query=body.query,
        scopes=body.scopes,
        pinned_memories=body.pinned_memories,
        local_only_candidates=body.local_only_candidates,
        include_local_only=body.include_local_only,
        k=body.k,
        max_tokens=body.max_tokens,
    )
    return {"count": len(results), "memories": results}


@router.post("/extract")
async def extract_and_resolve(body: ExtractRequest):
    extracted = await extractor.extract_candidates(
        user_message=body.user_message,
        assistant_message=body.assistant_message,
        db_profile_id=body.db_profile_id,
        previous_assistant_message=body.previous_assistant_message,
        intent=body.intent,
    )
    resolved = []
    for cand in extracted["candidates"]:
        existing = []
        if cand["sensitivity"] == "standard":
            existing = await store.search_memories_async(
                user_id=body.user_id,
                query=cand["content"],
                scopes=[cand["scope"], "global"],
                k=4,
            )
        decision = await resolver.resolve_candidate(cand, existing)
        resolved.append({"candidate": cand, "resolution": decision})
    return {
        "rejected_secrets": extracted["rejected_secrets"],
        "items": resolved,
    }
