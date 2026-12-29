import hmac
import os

from fastapi import Header, HTTPException

from app.config import INTERNAL_API_KEY


def require_internal_key(x_internal_key: str = Header("")):
    allow_insecure = os.getenv("ALLOW_NO_INTERNAL_KEY", "false").strip().lower() in ("1", "true", "yes")
    if not INTERNAL_API_KEY:
        if allow_insecure:
            return
        raise HTTPException(503, "INTERNAL_API_KEY is not configured on the AI service.")
    if not hmac.compare_digest(x_internal_key or "", INTERNAL_API_KEY):
        raise HTTPException(401, "Invalid internal key")
