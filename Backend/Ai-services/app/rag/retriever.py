"""Hybrid RAG retriever: ChromaDB Vector + SQLite FTS5 BM25 + RRF + optional reranker + DuckDB."""
import re
from functools import lru_cache
from typing import Any

from app.config import MAX_CONTEXT_CHARS, RAG_RERANK_MODE, RAG_RERANK_MODEL, TOP_K
from app.logging_utils import get_logger
from app.rag import bm25, embeddings, store, tables

logger = get_logger("rag.retriever")

RRF_K = 60
_WORD_RE = re.compile(r"[A-Za-z0-9_]{2,}")


@lru_cache(maxsize=1)
def _load_cross_encoder():
    from sentence_transformers import CrossEncoder

    return CrossEncoder(RAG_RERANK_MODEL)


def _format_location(name: str, row: dict[str, Any]) -> str:
    kind = row.get("kind") or ""
    if kind == "pptx_slide":
        return f"{name}, slide {row.get('page')}"
    if kind == "duckdb_table_schema" and row.get("table_name"):
        return f"{name}, table {row['table_name']}"
    if row.get("line_start") is not None and row.get("line_end") is not None:
        return f"{name}, lines {row['line_start']}-{row['line_end']}"
    return f"{name}, p. {row.get('page')}"


def _ensure_fts_backfill(user_id: str, file_ids: list[str]) -> None:
    """Lazy backfill so PDFs indexed before Phase 3.4 get BM25 hybrid search automatically."""
    for fid in file_ids:
        if not bm25.has_file(user_id, fid):
            existing = store.all_chunks(user_id, fid)
            if existing:
                bm25.replace_file_chunks(user_id, fid, existing)


def reciprocal_rank_fusion(
    vector_hits: list[dict[str, Any]],
    bm25_hits: list[dict[str, Any]],
    *,
    rrf_k: int = RRF_K,
) -> list[dict[str, Any]]:
    """Merge ranked vector and BM25 lists using Reciprocal Rank Fusion."""
    merged: dict[str, dict[str, Any]] = {}

    for rank, hit in enumerate(vector_hits, 1):
        cid = hit.get("chunk_id") or f"{hit['file_id']}:{hit.get('order', 0)}"
        entry = merged.setdefault(cid, {**hit, "chunk_id": cid, "rrf_score": 0.0, "matched_by": []})
        entry["vector_score"] = float(hit.get("vector_score", 0.0))
        entry["rrf_score"] += 1.0 / (rrf_k + rank)
        if "vector" not in entry["matched_by"]:
            entry["matched_by"].append("vector")

    for rank, hit in enumerate(bm25_hits, 1):
        cid = hit.get("chunk_id") or f"{hit['file_id']}:{hit.get('order', 0)}"
        entry = merged.setdefault(cid, {**hit, "chunk_id": cid, "rrf_score": 0.0, "matched_by": []})
        entry["bm25_score"] = float(hit.get("bm25_score", 0.0))
        entry["rrf_score"] += 1.0 / (rrf_k + rank)
        if "bm25" not in entry["matched_by"]:
            entry["matched_by"].append("bm25")

    ranked = sorted(merged.values(), key=lambda x: x["rrf_score"], reverse=True)
    for row in ranked:
        row["rrf_score"] = round(row["rrf_score"], 5)
        row.setdefault("vector_score", 0.0)
        row.setdefault("bm25_score", 0.0)
    return ranked


def rerank(query: str, candidates: list[dict[str, Any]], mode: str | None = None) -> list[dict[str, Any]]:
    """Optional lightweight reranker stage (`none` | `lexical` | `cross_encoder` | `llm`)."""
    if not candidates:
        return []
    active_mode = (mode or RAG_RERANK_MODE or "lexical").strip().lower()
    if active_mode == "none":
        return [{**c, "rerank_score": c["rrf_score"]} for c in candidates]

    if active_mode == "cross_encoder":
        try:
            model = _load_cross_encoder()
            pairs = [(query, c["text"][:1000]) for c in candidates]
            scores = model.predict(pairs)
            out = [{**c, "rerank_score": round(float(s), 4)} for c, s in zip(candidates, scores)]
            return sorted(out, key=lambda x: x["rerank_score"], reverse=True)
        except Exception:
            logger.warning("Cross-encoder reranker unavailable; falling back to lexical rerank")

    # Fast deterministic lexical + bigram boost (zero downloads, <1ms)
    q_tokens = [t.lower() for t in _WORD_RE.findall(query or "")]
    q_set = set(q_tokens)
    q_phrase = " ".join(q_tokens[:4]) if len(q_tokens) >= 2 else ""

    scored = []
    for c in candidates:
        text_lower = (c.get("text") or "").lower()
        t_set = set(_WORD_RE.findall(text_lower))
        coverage = (len(q_set & t_set) / max(1, len(q_set))) if q_set else 0.0
        phrase_boost = 0.2 if (q_phrase and q_phrase in text_lower) else 0.0
        both_boost = 0.1 if len(c.get("matched_by") or []) > 1 else 0.0
        combined = round(c["rrf_score"] * 20.0 + 0.5 * coverage + phrase_boost + both_boost, 4)
        scored.append({**c, "rerank_score": combined})
    return sorted(scored, key=lambda x: x["rerank_score"], reverse=True)


def retrieve_with_trace(
    user_id: str,
    files: list[dict],
    query: str,
    mode: str,
    *,
    rerank_mode: str | None = None,
) -> tuple[str, list[dict], dict[str, Any]]:
    """Return (context_text, sources, trace_meta) combining Vector + BM25 RRF + DuckDB tables."""
    if not files:
        return "", [], {"mode": mode, "hits": 0, "rerank_mode": "none"}

    names = {f["id"]: f["name"] for f in files}
    file_ids = list(names)

    # Check if any attached CSV/Excel files have DuckDB tables
    duck_tables = tables.list_tables_for_files(user_id, file_ids)
    table_context = ""
    if duck_tables:
        table_lines = [
            f"Structured DuckDB table available: `{t['table_name']}` "
            f"(file: {t['filename']}, sheet: {t['sheet_name']}, rows: {t['row_count']}, "
            f"columns: {', '.join(c['name'] + ':' + c['dtype'] for c in t['columns'])})"
            for t in duck_tables
        ]
        table_context = "\n".join(table_lines)

    if mode == "whole":
        share = MAX_CONTEXT_CHARS // len(names)
        blocks, sources = [], []
        for file_id, name in names.items():
            text, cut = "", False
            for row in store.all_chunks(user_id, file_id):
                block = f"[{_format_location(name, row)}]\n{row['text']}\n\n"
                if len(text) + len(block) > share:
                    cut = True
                    break
                text += block
            if text:
                note = f"[{name}: rest of the file left out, too long]" if cut else ""
                blocks.append(text + note)
                sources.append({"file_id": file_id, "name": name, "page": None})
        full = "\n\n".join(b for b in [table_context, *blocks] if b)
        return full, sources, {"mode": "whole", "hits": len(sources), "duckdb_tables": len(duck_tables)}

    _ensure_fts_backfill(user_id, file_ids)
    candidate_k = max(TOP_K * 3, 18)

    vec_hits = store.search(user_id, file_ids, embeddings.embed_query(query), candidate_k)
    lex_hits = bm25.search_bm25(user_id, file_ids, query, candidate_k)
    fused = reciprocal_rank_fusion(vec_hits, lex_hits)
    reranked = rerank(query, fused, mode=rerank_mode)[:TOP_K]

    context_blocks = [f"[{_format_location(names[h['file_id']], h)}]\n{h['text']}" for h in reranked]
    if table_context:
        context_blocks.insert(0, f"[DuckDB Registered Tables]\n{table_context}")
    context = "\n\n".join(context_blocks)

    sources = []
    seen_keys = set()
    for h in reranked:
        key = (h["file_id"], h.get("page"), h.get("line_start"))
        if key in seen_keys:
            continue
        seen_keys.add(key)
        sources.append(
            {
                "file_id": h["file_id"],
                "name": names[h["file_id"]],
                "file_type": h.get("file_type") or "",
                "page": h.get("page"),
                "char_start": h.get("char_start"),
                "char_end": h.get("char_end"),
                "line_start": h.get("line_start"),
                "line_end": h.get("line_end"),
                "excerpt": str(h.get("text") or "").strip()[:320],
                "vector_score": h.get("vector_score", 0.0),
                "bm25_score": h.get("bm25_score", 0.0),
                "rrf_score": h.get("rrf_score", 0.0),
                "rerank_score": h.get("rerank_score", 0.0),
                "matched_by": h.get("matched_by", []),
            }
        )

    trace = {
        "mode": "hybrid_rrf",
        "rerank_mode": (rerank_mode or RAG_RERANK_MODE or "lexical"),
        "vector_candidates": len(vec_hits),
        "bm25_candidates": len(lex_hits),
        "fused_candidates": len(fused),
        "returned": len(reranked),
        "duckdb_tables": len(duck_tables),
    }
    return context, sources, trace


def retrieve(user_id: str, files: list[dict], query: str, mode: str) -> tuple[str, list[dict]]:
    """Backward-compatible wrapper returning (context_text, sources)."""
    context, sources, _ = retrieve_with_trace(user_id, files, query, mode)
    return context, sources
