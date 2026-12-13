from fastapi import Header, HTTPException

from app.config import INTERNAL_API_KEY


def require_internal_key(x_internal_key: str = Header("")):
    if INTERNAL_API_KEY and x_internal_key != INTERNAL_API_KEY:
        raise HTTPException(401, "Invalid internal key")
