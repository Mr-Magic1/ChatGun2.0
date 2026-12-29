"""Async-safe per-turn execution trace collector (node timings, tokens, est. cost, RAG scores, MCP I/O)."""
import contextvars
import time
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

_CURRENT_TRACE: contextvars.ContextVar["TurnTrace | None"] = contextvars.ContextVar(
    "chatgun_current_trace", default=None
)

# Approximate USD per 1M tokens (input, output)
_PRICING_PER_1M: list[tuple[str, float, float]] = [
    ("local", 0.0, 0.0),
    ("ollama", 0.0, 0.0),
    ("flash-lite", 0.075, 0.30),
    ("flash", 0.15, 0.60),
    ("pro", 1.25, 5.00),
]

_SECRET_KEYS = (
    "password", "passwd", "token", "secret", "uri", "api_key", "apikey",
    "authorization", "private_key", "public_key", "fields_json",
)


def estimate_cost_usd(model: str, input_tokens: int, output_tokens: int) -> float:
    m = (model or "").lower()
    in_rate, out_rate = 0.15, 0.60
    for needle, ir, or_ in _PRICING_PER_1M:
        if needle in m:
            in_rate, out_rate = ir, or_
            break
    cost = (max(0, input_tokens) * in_rate + max(0, output_tokens) * out_rate) / 1_000_000.0
    return round(cost, 6)


def sanitize_io(obj: Any, depth: int = 0) -> Any:
    if depth > 3:
        return "..."
    if isinstance(obj, dict):
        out = {}
        for k, v in list(obj.items())[:15]:
            lk = str(k).lower()
            if lk == "fields_json":
                out[k] = "[REDACTED]"
            elif any(sk in lk for sk in _SECRET_KEYS):
                out[k] = "[REDACTED]"
            else:
                out[k] = sanitize_io(v, depth + 1)
        return out
    if isinstance(obj, list):
        return [sanitize_io(x, depth + 1) for x in obj[:8]]
    if isinstance(obj, str):
        return obj[:240] + ("..." if len(obj) > 240 else "")
    if obj is None or isinstance(obj, (int, float, bool)):
        return obj
    return str(obj)[:160]


class TurnTrace:
    def __init__(self, *, user_id: str, thread_id: str, model: str) -> None:
        self.trace_id = uuid4().hex[:16]
        self.user_id = user_id
        self.thread_id = thread_id
        self.model = model
        self.started_at = datetime.now(timezone.utc).isoformat()
        self._t0 = time.perf_counter()
        self.spans: list[dict[str, Any]] = []
        self.input_tokens = 0
        self.output_tokens = 0
        self.estimated_cost_usd = 0.0
        self.failing_node: str | None = None
        self.error: str | None = None
        self.rag_scores: list[dict[str, Any]] = []

    def now_ms(self) -> float:
        return round((time.perf_counter() - self._t0) * 1000.0, 2)

    def add_span(
        self,
        *,
        node: str,
        offset_ms: float,
        duration_ms: float,
        input_tokens: int = 0,
        output_tokens: int = 0,
        model: str | None = None,
        cache_hit: bool = False,
        rag_scores: list[dict[str, Any]] | None = None,
        tool_io: Any = None,
        error: str | None = None,
    ) -> dict[str, Any]:
        span_model = model or self.model
        span_cost = estimate_cost_usd(span_model, input_tokens, output_tokens)
        self.input_tokens += max(0, int(input_tokens))
        self.output_tokens += max(0, int(output_tokens))
        self.estimated_cost_usd = round(self.estimated_cost_usd + span_cost, 6)
        if error and not self.failing_node:
            self.failing_node = node
            self.error = str(error)[:400]
        if rag_scores:
            self.rag_scores = rag_scores

        span = {
            "node": node,
            "started_at": self.started_at,
            "offset_ms": round(max(0.0, offset_ms), 2),
            "duration_ms": round(max(0.0, duration_ms), 2),
            "input_tokens": int(input_tokens),
            "output_tokens": int(output_tokens),
            "estimated_cost_usd": span_cost,
            "model": span_model,
            "cache_hit": bool(cache_hit),
            "rag_scores": rag_scores[:6] if rag_scores else [],
            "tool_io": sanitize_io(tool_io) if tool_io is not None else None,
            "error": str(error)[:300] if error else None,
        }
        self.spans.append(span)
        return span

    def finalize(self) -> dict[str, Any]:
        total_ms = self.now_ms()
        return {
            "trace_id": self.trace_id,
            "user_id": self.user_id,
            "thread_id": self.thread_id,
            "model": self.model,
            "started_at": self.started_at,
            "total_duration_ms": total_ms,
            "input_tokens": self.input_tokens,
            "output_tokens": self.output_tokens,
            "estimated_cost_usd": self.estimated_cost_usd,
            "failing_node": self.failing_node,
            "error": self.error,
            "rag_scores": self.rag_scores[:6],
            "spans": self.spans,
        }


def set_current_trace(trace: TurnTrace):
    return _CURRENT_TRACE.set(trace)


def reset_current_trace(token) -> None:
    _CURRENT_TRACE.reset(token)


def get_current_trace() -> TurnTrace | None:
    return _CURRENT_TRACE.get()
