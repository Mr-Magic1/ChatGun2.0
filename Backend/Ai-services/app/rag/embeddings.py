from functools import lru_cache

from google import genai
from google.genai import types

from app.config import EMBED_MODEL, GOOGLE_API_KEY

BATCH = 50


@lru_cache
def _client():
    return genai.Client(api_key=GOOGLE_API_KEY)


def _embed(texts: list[str], task: str) -> list[list[float]]:
    vectors = []
    for i in range(0, len(texts), BATCH):
        result = _client().models.embed_content(
            model=EMBED_MODEL,
            contents=texts[i : i + BATCH],
            config=types.EmbedContentConfig(task_type=task),
        )
        vectors += [list(e.values) for e in result.embeddings]
    return vectors


def embed_documents(texts: list[str]) -> list[list[float]]:
    return _embed(texts, "RETRIEVAL_DOCUMENT")


def embed_query(text: str) -> list[float]:
    return _embed([text], "RETRIEVAL_QUERY")[0]
