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
