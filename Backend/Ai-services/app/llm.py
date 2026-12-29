"""Multi-provider LLM Model Router with hard fail-closed Local-Only Privacy Routing.

Supports:
- Cloud providers: Gemini (default), optional OpenAI / Anthropic drop-ins via env.
- Local providers: Ollama (`ChatOllama`), LM Studio (OpenAI-compatible localhost server).
- Hard `local_only` lock: refuses to fall back to any cloud LLM or embedding endpoint
  when Ollama / LM Studio is offline or unconfigured.
"""
import contextlib
import contextvars
from functools import lru_cache
from typing import Any

import requests
from langchain_google_genai import ChatGoogleGenerativeAI

from app.config import (
    ANTHROPIC_API_KEY,
    ANTHROPIC_CHAT_MODEL,
    CHAT_MODEL,
    GOOGLE_API_KEY,
    LLM_PROVIDER,
    LMSTUDIO_BASE_URL,
    LMSTUDIO_CHAT_MODEL,
    LMSTUDIO_EMBED_MODEL,
    LOCAL_DEFAULT_PROVIDER,
    OLLAMA_BASE_URL,
    OLLAMA_CHAT_MODEL,
    OLLAMA_EMBED_MODEL,
    OPENAI_API_KEY,
    OPENAI_BASE_URL,
    OPENAI_CHAT_MODEL,
)

CLOUD_PROVIDERS = frozenset({"gemini", "openai", "anthropic"})
LOCAL_PROVIDERS = frozenset({"ollama", "lmstudio"})
ALL_PROVIDERS = CLOUD_PROVIDERS | LOCAL_PROVIDERS

_ACTIVE_PROVIDER: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "chatgun_active_llm_provider", default=None
)
_LOCAL_ONLY_LOCK: contextvars.ContextVar[bool] = contextvars.ContextVar(
    "chatgun_local_only_lock", default=False
)


class LocalOnlyError(RuntimeError):
    """Raised when a local_only request cannot safely execute on a local model."""


def is_local_provider(provider: str | None) -> bool:
    return (provider or "").strip().lower() in LOCAL_PROVIDERS


def is_local_only_locked() -> bool:
    return bool(_LOCAL_ONLY_LOCK.get())


def resolve_provider(requested: str | None = None, *, local_only: bool = False) -> str:
    clean = (requested or "").strip().lower()
    default_local = LOCAL_DEFAULT_PROVIDER if LOCAL_DEFAULT_PROVIDER in LOCAL_PROVIDERS else "ollama"
    if local_only:
        if clean in LOCAL_PROVIDERS:
            return clean
        if clean in CLOUD_PROVIDERS:
            raise LocalOnlyError(
                f"Blocked cloud provider '{clean}' because this thread/data is locked to local_only mode."
            )
        return default_local
    if clean in ALL_PROVIDERS:
        return clean
    if LLM_PROVIDER in ALL_PROVIDERS:
        return LLM_PROVIDER
    return "gemini"


def model_for_provider(provider: str) -> str:
    p = (provider or "gemini").strip().lower()
    if p == "openai":
        return OPENAI_CHAT_MODEL
    if p == "anthropic":
        return ANTHROPIC_CHAT_MODEL
    if p == "ollama":
        return OLLAMA_CHAT_MODEL
    if p == "lmstudio":
        return LMSTUDIO_CHAT_MODEL
    return CHAT_MODEL


def active_provider_info(provider: str | None = None, *, local_only: bool | None = None) -> dict[str, Any]:
    locked = is_local_only_locked() if local_only is None else bool(local_only)
    p = (provider or _ACTIVE_PROVIDER.get() or resolve_provider(local_only=locked)).strip().lower()
    model = model_for_provider(p)
    local = is_local_provider(p)
    if local:
        label = "Local Ollama" if p == "ollama" else "Local LM Studio"
        badge = f"{label} — data stays on device"
    else:
        name = {"gemini": "Gemini", "openai": "OpenAI", "anthropic": "Anthropic"}.get(p, p.title())
        badge = name
    return {
        "provider": p,
        "model": model,
        "is_local": local,
        "local_only_locked": locked,
        "badge_label": badge,
    }


@contextlib.contextmanager
def llm_routing_context(*, provider: str | None = None, local_only: bool = False):
    resolved = resolve_provider(provider, local_only=local_only)
    p_tok = _ACTIVE_PROVIDER.set(resolved)
    l_tok = _LOCAL_ONLY_LOCK.set(bool(local_only))
    try:
        yield resolved
    finally:
        _ACTIVE_PROVIDER.reset(p_tok)
        _LOCAL_ONLY_LOCK.reset(l_tok)


def check_local_health(provider: str | None = None, timeout_s: float = 2.5) -> dict[str, Any]:
    p = (provider or LOCAL_DEFAULT_PROVIDER).strip().lower()
    if p not in LOCAL_PROVIDERS:
        p = "ollama"
    if p == "lmstudio":
        url = f"{LMSTUDIO_BASE_URL}/models"
        base_url = LMSTUDIO_BASE_URL
        chat_model = LMSTUDIO_CHAT_MODEL
        embed_model = LMSTUDIO_EMBED_MODEL
    else:
        url = f"{OLLAMA_BASE_URL}/api/tags"
        base_url = OLLAMA_BASE_URL
        chat_model = OLLAMA_CHAT_MODEL
        embed_model = OLLAMA_EMBED_MODEL
    try:
        resp = requests.get(url, timeout=timeout_s)
        resp.raise_for_status()
        data = resp.json() if resp.text else {}
        if p == "lmstudio":
            models = [str(m.get("id") or "") for m in (data.get("data") or []) if m.get("id")]
        else:
            models = [str(m.get("name") or "") for m in (data.get("models") or []) if m.get("name")]
        return {
            "ok": True,
            "provider": p,
            "base_url": base_url,
            "chat_model": chat_model,
            "embed_model": embed_model,
            "models": models[:20],
            "error": "",
        }
    except Exception as exc:
        return {
            "ok": False,
            "provider": p,
            "base_url": base_url,
            "chat_model": chat_model,
            "embed_model": embed_model,
            "models": [],
            "error": str(exc)[:200],
        }


def assert_local_ready(provider: str | None = None) -> dict[str, Any]:
    p = resolve_provider(provider, local_only=True)
    health = check_local_health(p)
    if not health["ok"]:
        raise LocalOnlyError(
            f"Hard local-only mode blocked this request because {p} ({health['base_url']}) is offline. "
            "No data was sent to any cloud LLM or embedding endpoint."
        )
    return health


def get_router_status() -> dict[str, Any]:
    default_p = resolve_provider()
    return {
        "default_provider": default_p,
        "default_model": model_for_provider(default_p),
        "default_local_provider": LOCAL_DEFAULT_PROVIDER if LOCAL_DEFAULT_PROVIDER in LOCAL_PROVIDERS else "ollama",
        "cloud_providers": {
            "gemini": {"configured": bool(GOOGLE_API_KEY), "model": CHAT_MODEL},
            "openai": {"configured": bool(OPENAI_API_KEY), "model": OPENAI_CHAT_MODEL},
            "anthropic": {"configured": bool(ANTHROPIC_API_KEY), "model": ANTHROPIC_CHAT_MODEL},
        },
        "local_providers": {
            "ollama": check_local_health("ollama"),
            "lmstudio": check_local_health("lmstudio"),
        },
    }


@lru_cache(maxsize=8)
def _build_llm(provider: str):
    if provider == "gemini":
        return ChatGoogleGenerativeAI(model=CHAT_MODEL, google_api_key=GOOGLE_API_KEY)
    if provider == "openai":
        if not OPENAI_API_KEY:
            raise RuntimeError("OPENAI_API_KEY is not configured.")
        from langchain_openai import ChatOpenAI

        kwargs: dict[str, Any] = {"model": OPENAI_CHAT_MODEL, "api_key": OPENAI_API_KEY}
        if OPENAI_BASE_URL:
            kwargs["base_url"] = OPENAI_BASE_URL
        return ChatOpenAI(**kwargs)
    if provider == "anthropic":
        if not ANTHROPIC_API_KEY:
            raise RuntimeError("ANTHROPIC_API_KEY is not configured.")
        try:
            from langchain_anthropic import ChatAnthropic
        except ImportError as exc:
            raise RuntimeError("Optional package missing. Run `pip install langchain-anthropic` to use Anthropic.") from exc
        return ChatAnthropic(model=ANTHROPIC_CHAT_MODEL, api_key=ANTHROPIC_API_KEY)
    if provider == "ollama":
        from langchain_ollama import ChatOllama

        return ChatOllama(model=OLLAMA_CHAT_MODEL, base_url=OLLAMA_BASE_URL)
    if provider == "lmstudio":
        from langchain_openai import ChatOpenAI

        return ChatOpenAI(model=LMSTUDIO_CHAT_MODEL, base_url=LMSTUDIO_BASE_URL, api_key="lm-studio")
    raise ValueError(f"Unsupported LLM provider: {provider}")


def get_llm(provider: str | None = None, *, local_only: bool | None = None):
    locked = is_local_only_locked() if local_only is None else bool(local_only)
    chosen = resolve_provider(provider or _ACTIVE_PROVIDER.get(), local_only=locked)
    if locked and not is_local_provider(chosen):
        raise LocalOnlyError(
            f"Hard local-only violation blocked cloud LLM provider '{chosen}'."
        )
    return _build_llm(chosen)
