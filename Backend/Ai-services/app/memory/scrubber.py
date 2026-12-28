"""Secret and credential scrubber preventing sensitive data from entering Long-Term Memory."""
import re

_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("mongodb_uri", re.compile(r"mongodb(?:\+srv)?://[^/\s]+:[^@\s]+@", re.IGNORECASE)),
    ("aws_access_key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("google_api_key", re.compile(r"\bAIza[0-9A-Za-z_\-]{30,}\b")),
    ("github_token", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b")),
    ("github_pat", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b")),
    ("sk_api_key", re.compile(r"\bsk-[A-Za-z0-9_\-]{20,}\b")),
    ("jwt_token", re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b")),
    ("private_key", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
    ("bearer_token", re.compile(r"\bBearer\s+[A-Za-z0-9._\-]{20,}\b", re.IGNORECASE)),
    ("password_assignment", re.compile(r"(?i)\b(?:password|passwd|api[_-]?key|secret|private[_-]?key)\s*[:=]\s*['\"]?[^\s'\"]{6,}")),
]


def detect_secret(text: str) -> str | None:
    """Return the matched secret rule name if sensitive material is detected, else None."""
    raw = str(text or "")
    for rule_name, pattern in _PATTERNS:
        if pattern.search(raw):
            return rule_name
    return None


def contains_secret(text: str) -> bool:
    return detect_secret(text) is not None


def scrub_secrets(text: str) -> str:
    """Redact recognized secrets from a string."""
    out = str(text or "")
    for rule_name, pattern in _PATTERNS:
        out = pattern.sub(f"[REDACTED:{rule_name}]", out)
    return out
