"""Embedding router supporting Gemini cloud embeddings and fail-closed local Ollama/LM Studio embeddings."""
from functools import lru_cache

import requests
from google import genai
from google.genai import types

from app.config import (
    EMBED_MODEL,
    GOOGLE_API_KEY,
    LMSTUDIO_BASE_URL,
    LMSTUDIO_EMBED_MODEL,
    LOCAL_EMBED_PROVIDER,
    OLLAMA_BASE_URL,
    OLLAMA_EMBED_MODEL,
)
from app.llm import LocalOnlyError, is_local_only_locked

BATCH = 50


@lru_cache
def _client():
    return genai.Client(api_key=GOOGLE_API_KEY)


def _embed_local(texts: list[str], provider: str = "") -> list[list[float]]:
    prov = (provider or LOCAL_EMBED_PROVIDER or "ollama").strip().lower()
    try:
        if prov == "lmstudio":
            resp = requests.post(
                f"{LMSTUDIO_BASE_URL}/embeddings",
                json={"model": LMSTUDIO_EMBED_MODEL, "input": texts},
                timeout=30,
            )
            resp.raise_for_status()
            data = resp.json().get("data") or []
            return [list(item["embedding"]) for item in data]

        # Ollama /api/embed (newer batch endpoint) with fallback to /api/embeddings
        resp = requests.post(
            f"{OLLAMA_BASE_URL}/api/embed",
            json={"model": OLLAMA_EMBED_MODEL, "input": texts},
            timeout=30,
        )
        if resp.status_code == 404:
            vectors = []
            for txt in texts:
                one = requests.post(
                    f"{OLLAMA_BASE_URL}/api/embeddings",
                    json={"model": OLLAMA_EMBED_MODEL, "prompt": txt},
                    timeout=30,
                )
                one.raise_for_status()
                vectors.append(list(one.json()["embedding"]))
            return vectors
        resp.raise_for_status()
        return [list(v) for v in (resp.json().get("embeddings") or [])]
    except Exception as exc:
        raise LocalOnlyError(
            f"Hard local-only mode blocked cloud embeddings because local '{prov}' embedding server is offline: {exc}"
        ) from exc


def _embed(texts: list[str], task: str, *, local_only: bool | None = None) -> list[list[float]]:
    use_local = is_local_only_locked() if local_only is None else bool(local_only)
    if use_local:
        vectors = []
        for i in range(0, len(texts), BATCH):
            vectors += _embed_local(texts[i : i + BATCH])
        return vectors

    vectors = []
    for i in range(0, len(texts), BATCH):
        result = _client().models.embed_content(
            model=EMBED_MODEL,
            contents=texts[i : i + BATCH],
            config=types.EmbedContentConfig(task_type=task),
        )
        vectors += [list(e.values) for e in result.embeddings]
    return vectors


def embed_documents(texts: list[str], *, local_only: bool | None = None) -> list[list[float]]:
    return _embed(texts, "RETRIEVAL_DOCUMENT", local_only=local_only)


def embed_query(text: str, *, local_only: bool | None = None) -> list[float]:
    return _embed([text], "RETRIEVAL_QUERY", local_only=local_only)[0]
