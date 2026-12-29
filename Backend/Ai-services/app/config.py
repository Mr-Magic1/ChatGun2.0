import os
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()

BASE_DIR = Path(__file__).resolve().parents[1]
DATA_DIR = Path(os.getenv("DATA_DIR", BASE_DIR / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)

CHECKPOINT_DB = DATA_DIR / "checkpoints.sqlite"
CHROMA_DIR = DATA_DIR / "chroma"

GOOGLE_API_KEY = os.getenv("GOOGLE_API_KEY", "")
CHAT_MODEL = os.getenv("CHAT_MODEL", "gemini-3.5-flash-lite")
EMBED_MODEL = os.getenv("EMBED_MODEL", "gemini-embedding-001")
INTERNAL_API_KEY = os.getenv("INTERNAL_API_KEY", "")

# Multi-provider Model Router & Local-Only Privacy Routing (Ollama / LM Studio)
LLM_PROVIDER = os.getenv("LLM_PROVIDER", "gemini").strip().lower()
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")
OPENAI_CHAT_MODEL = os.getenv("OPENAI_CHAT_MODEL", "gpt-4o-mini").strip()
OPENAI_BASE_URL = os.getenv("OPENAI_BASE_URL", "").strip()
ANTHROPIC_API_KEY = os.getenv("ANTHROPIC_API_KEY", "")
ANTHROPIC_CHAT_MODEL = os.getenv("ANTHROPIC_CHAT_MODEL", "claude-3-5-haiku-latest").strip()
OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").strip().rstrip("/")
OLLAMA_CHAT_MODEL = os.getenv("OLLAMA_CHAT_MODEL", "llama3.1:8b").strip()
OLLAMA_EMBED_MODEL = os.getenv("OLLAMA_EMBED_MODEL", "nomic-embed-text").strip()
LMSTUDIO_BASE_URL = os.getenv("LMSTUDIO_BASE_URL", "http://127.0.0.1:1234/v1").strip().rstrip("/")
LMSTUDIO_CHAT_MODEL = os.getenv("LMSTUDIO_CHAT_MODEL", "local-model").strip()
LMSTUDIO_EMBED_MODEL = os.getenv("LMSTUDIO_EMBED_MODEL", "nomic-embed-text").strip()
LOCAL_DEFAULT_PROVIDER = os.getenv("LOCAL_DEFAULT_PROVIDER", "ollama").strip().lower()
LOCAL_EMBED_PROVIDER = os.getenv("LOCAL_EMBED_PROVIDER", "ollama").strip().lower()

# Short-term memory
MAX_MESSAGES = 12        # summarize once the history grows past this
KEEP_MESSAGES = 6        # most recent messages kept word for word

# RAG
CHUNK_SIZE = 1000
CHUNK_OVERLAP = 150
TOP_K = 6
MAX_CONTEXT_CHARS = 60_000
RAG_RERANK_MODE = os.getenv("RAG_RERANK_MODE", "lexical").strip().lower()
RAG_RERANK_MODEL = os.getenv("RAG_RERANK_MODEL", "cross-encoder/ms-marco-MiniLM-L-6-v2").strip()

# Multi-Step Planner & Database Tool Calling
MAX_PLAN_STEPS = int(os.getenv("MAX_PLAN_STEPS", "8"))
DB_NATIVE_TOOL_CALLING = os.getenv("DB_NATIVE_TOOL_CALLING", "true").strip().lower() not in ("0", "false", "no")
