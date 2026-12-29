"""Security guards for the isolated Playwright Browser MCP server.

- URL scheme & cloud-metadata SSRF guards.
- CAPTCHA / anti-bot challenge detection (stop cleanly, never bypass).
- Secret redaction for form previews / audit logs and upload denylist.
- Destructive / auth button classifier for `browser_click_safe`.
"""
import fnmatch
import ipaddress
import os
import re
import socket
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

_ALLOWED_SCHEMES = frozenset({"http", "https"})
_BLOCKED_HOSTS = frozenset({
    "169.254.169.254",
    "metadata.google.internal",
    "metadata.goog",
    "100.100.100.200",
    "fd00:ec2::254",
})

_SENSITIVE_FIELD_RE = re.compile(
    r"(?:pass(?:word|wd)?|secret|token|api[_\-]?key|card|cc[_\-]?num|cvv|cvc|ssn|otp|pin|auth)",
    re.IGNORECASE,
)

_DESTRUCTIVE_CLICK_RE = re.compile(
    r"\b(?:delete|remove|destroy|drop|purge|erase|wipe|reset|deactivate|terminate|revoke|"
    r"cancel\s+subscription|unsubscribe|close\s+account|disable|submit|send|post|publish|"
    r"deploy|merge|approve|reject|confirm|buy|purchase|pay|checkout|order|transfer|wire|"
    r"sign\s+in|log\s+in|login|sign\s+up|register|authorize|allow\s+access|grant)\b",
    re.IGNORECASE,
)

_SECRET_UPLOAD_PATTERNS = (
    ".env",
    ".env.*",
    "*.pem",
    "*.key",
    "*.p12",
    "*.pfx",
    "*.jks",
    "id_rsa*",
    "id_ed25519*",
    ".vault.key",
    "credentials.json",
    "secrets.json",
)

_BOT_GATE_HTML_MARKERS: tuple[tuple[str, str], ...] = (
    ("recaptcha", r"(?:g-recaptcha|www\.google\.com/recaptcha/api|recaptcha/enterprise)"),
    ("hcaptcha", r"(?:h-captcha|js\.hcaptcha\.com|hcaptcha\.com/1/api)"),
    ("cloudflare_turnstile", r"(?:cf-turnstile|challenges\.cloudflare\.com/turnstile)"),
    ("cloudflare_challenge", r"(?:/cdn-cgi/challenge-platform|cf-browser-verification|__cf_chl_)"),
    ("altcha", r"(?:altcha-widget|altcha\.org)"),
    ("datadome", r"(?:geo\.captcha-delivery\.com|datadome)"),
    ("perimeterx", r"(?:px-captcha|captcha\.px-cdn\.net)"),
)

_BOT_GATE_TEXT_MARKERS: tuple[tuple[str, str], ...] = (
    ("verify_human", r"(?:verify\s+you\s+are\s+human|confirm\s+you\s+are\s+human|are\s+you\s+a\s+robot)"),
    ("cloudflare_interstitial", r"(?:checking\s+your\s+browser\s+before\s+accessing|just\s+a\s+moment\.\.\.|enable\s+javascript\s+and\s+cookies\s+to\s+continue)"),
    ("captcha_prompt", r"(?:complete\s+the\s+security\s+check|solve\s+the\s+captcha|press\s*(?:&|and)\s*hold\s+to\s+confirm)"),
)

_SYSTEM_BROWSERS = (
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
)


def _check_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address, *, block_private: bool, host: str) -> None:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    if str(ip) in _BLOCKED_HOSTS:
        raise ValueError(f"Blocked metadata host: {host}")
    if ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
        raise ValueError(f"Blocked restricted IP address: {host}")
    if block_private and (ip.is_private or ip.is_loopback):
        raise ValueError(f"Blocked private/local IP address: {host}")


def validate_url(raw_url: str, *, allow_localhost: bool | None = None) -> str:
    """Allow http(s) URLs only; resolve DNS and block metadata IPs (and loopback/private IPs by default)."""
    url = str(raw_url or "").strip()
    if not url:
        raise ValueError("URL is required.")
    parsed = urlparse(url)
    scheme = (parsed.scheme or "").lower()
    if scheme not in _ALLOWED_SCHEMES:
        raise ValueError(f"Blocked URL scheme '{scheme or 'none'}'. Only http:// and https:// are allowed.")
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        raise ValueError("URL is missing a hostname.")
    if host in _BLOCKED_HOSTS:
        raise ValueError(f"Blocked metadata host: {host}")

    if allow_localhost is None:
        block_private = os.getenv("BROWSER_BLOCK_PRIVATE_IPS", "true").strip().lower() not in ("0", "false", "no")
    else:
        block_private = not allow_localhost

    # First check direct IP literals (including IPv4-mapped IPv6)
    try:
        ip = ipaddress.ip_address(host)
        _check_ip(ip, block_private=block_private, host=host)
        return url
    except ValueError as exc:
        if str(exc).startswith("Blocked "):
            raise

    # Resolve hostnames (also catches decimal/hex/octal IPv4 forms via getaddrinfo on most OSes)
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if scheme == "https" else 80), proto=socket.IPPROTO_TCP)
    except socket.gaierror:
        # Unresolvable host — allow Playwright to fail normally unless it was an obvious numeric trick
        if re.match(r"^(?:0x[0-9a-f]+|\d+)$", host, re.IGNORECASE):
            raise ValueError(f"Blocked numeric host representation: {host}")
        return url
    for info in infos:
        addr = info[4][0]
        try:
            _check_ip(ipaddress.ip_address(addr), block_private=block_private, host=host)
        except ValueError as exc:
            if str(exc).startswith("Blocked "):
                raise
    return url


def detect_bot_gate(*, url: str = "", title: str = "", html: str = "", text: str = "") -> dict[str, Any]:
    """Detect CAPTCHAs and anti-bot gates. Callers MUST stop cleanly and notify the user."""
    hay_html = f"{url}\n{html[:60_000]}"
    for detector, pattern in _BOT_GATE_HTML_MARKERS:
        if re.search(pattern, hay_html, re.IGNORECASE):
            return {
                "blocked": True,
                "reason": "captcha_or_bot_gate",
                "detector": detector,
                "message": (
                    f"Stopped cleanly: detected anti-bot challenge ({detector}). "
                    "ChatGun does not solve or bypass CAPTCHAs. Please complete it directly in a visible browser."
                ),
            }
    hay_text = f"{title}\n{text[:10_000]}"
    for detector, pattern in _BOT_GATE_TEXT_MARKERS:
        if re.search(pattern, hay_text, re.IGNORECASE):
            return {
                "blocked": True,
                "reason": "captcha_or_bot_gate",
                "detector": detector,
                "message": (
                    f"Stopped cleanly: detected verification challenge ({detector}). "
                    "ChatGun does not solve or bypass CAPTCHAs. Please complete it directly in a visible browser."
                ),
            }
    return {"blocked": False, "reason": None, "detector": None, "message": ""}


def redact_fields(fields: dict[str, Any]) -> dict[str, Any]:
    """Redact sensitive form field values before storing in HITL previews or audit logs."""
    redacted: dict[str, Any] = {}
    for key, val in (fields or {}).items():
        if _SENSITIVE_FIELD_RE.search(str(key)):
            redacted[str(key)] = "[REDACTED]"
        else:
            s = str(val)
            redacted[str(key)] = s[:120] + ("..." if len(s) > 120 else "")
    return redacted


def is_destructive_or_auth_label(text: str, element_type: str = "") -> bool:
    """Return True if a clickable element looks destructive, transactional, submit, or auth-related."""
    if str(element_type or "").strip().lower() in {"submit", "password", "file", "image"}:
        return True
    return bool(_DESTRUCTIVE_CLICK_RE.search(str(text or "")))


def validate_upload_path(file_path: str) -> Path:
    """Ensure upload file exists, is inside optional allowed roots, and is not a secret credential file."""
    raw = str(file_path or "")
    if ":" in Path(raw).name:
        raise ValueError("Access denied: NTFS alternate data streams are blocked.")
    target = Path(raw).expanduser().resolve()
    if not target.is_file():
        raise ValueError(f"Upload file not found: {target.name}")
    parts = [p.lower() for p in target.parts]
    if ".git" in parts:
        raise ValueError(f"Access denied: '{target.name}' inside .git cannot be uploaded.")
    name = target.name.lower()
    if name not in {".env.example", ".env.sample", ".env.template"}:
        for seg in parts:
            if any(fnmatch.fnmatch(seg, pat) for pat in _SECRET_UPLOAD_PATTERNS):
                raise ValueError(f"Access denied: '{target.name}' is blocked by the secret-file denylist.")
    allowed_raw = (os.getenv("BROWSER_UPLOAD_ALLOWED_ROOTS") or "").strip()
    if allowed_raw:
        allowed_roots = [Path(p.strip()).resolve() for p in allowed_raw.split(os.pathsep) if p.strip()]
        if allowed_roots and not any(target == r or r in target.parents for r in allowed_roots):
            raise ValueError(f"Access denied: '{target.name}' is outside BROWSER_UPLOAD_ALLOWED_ROOTS.")
    return target


def find_browser_executable() -> tuple[str | None, str]:
    """Return (executable_path_or_none, source_label). Prefers explicit env, then Playwright Chromium, else system Chrome/Edge."""
    explicit = (os.getenv("BROWSER_EXECUTABLE_PATH") or "").strip()
    if explicit:
        if not Path(explicit).is_file():
            raise ValueError(f"BROWSER_EXECUTABLE_PATH does not exist: {explicit}")
        return explicit, "env_override"
    prefer_system = os.getenv("BROWSER_PREFER_SYSTEM", "true").strip().lower() not in ("0", "false", "no")
    if prefer_system:
        for candidate in _SYSTEM_BROWSERS:
            if Path(candidate).is_file():
                return candidate, "system_browser"
    return None, "playwright_chromium"


def allow_user_profile_dir() -> str | None:
    """Isolated ephemeral context by default; only honor explicit user-data-dir when opted in."""
    if os.getenv("BROWSER_ALLOW_USER_DATA_DIR", "false").strip().lower() not in ("1", "true", "yes"):
        return None
    raw = (os.getenv("BROWSER_USER_DATA_DIR") or "").strip()
    return raw if raw and Path(raw).is_dir() else None
