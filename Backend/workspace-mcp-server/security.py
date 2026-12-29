"""Strict workspace path-traversal jail, .gitignore filter, secret-file denylist, and unified diff helper."""
import difflib
import fnmatch
import os
import threading
from pathlib import Path

_LOCK = threading.Lock()
_ALLOWED_ROOTS: list[dict[str, str]] = []

_ALWAYS_SKIP_DIRS = frozenset({".git", "node_modules", "__pycache__", ".venv", "venv", "dist", "build", ".pytest_cache"})
_SECRET_FILE_PATTERNS = (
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
_ALLOWED_ENV_TEMPLATES = frozenset({".env.example", ".env.sample", ".env.template"})


def _load_env_roots() -> None:
    raw = (os.getenv("WORKSPACE_ALLOWED_ROOTS") or "").strip()
    if not raw:
        return
    for entry in raw.split(os.pathsep):
        cleaned = entry.strip()
        if cleaned and Path(cleaned).exists():
            register_root(cleaned, label=Path(cleaned).name)


def register_root(path: str, label: str = "") -> dict[str, str]:
    resolved = Path(str(path or "")).expanduser().resolve()
    if not resolved.exists() or not resolved.is_dir():
        raise ValueError(f"Workspace root directory does not exist: {path}")
    str_path = str(resolved)
    with _LOCK:
        if not any(r["path"].lower() == str_path.lower() for r in _ALLOWED_ROOTS):
            _ALLOWED_ROOTS.append({"path": str_path, "label": (label or resolved.name).strip()})
        return next(r for r in _ALLOWED_ROOTS if r["path"].lower() == str_path.lower())


def remove_root(path: str) -> bool:
    resolved = str(Path(str(path or "")).expanduser().resolve()).lower()
    with _LOCK:
        before = len(_ALLOWED_ROOTS)
        _ALLOWED_ROOTS[:] = [r for r in _ALLOWED_ROOTS if r["path"].lower() != resolved]
        return len(_ALLOWED_ROOTS) < before


def list_roots() -> list[dict[str, str]]:
    with _LOCK:
        return list(_ALLOWED_ROOTS)


def is_secret_path(target: Path, root: Path | None = None) -> bool:
    rel = target.relative_to(root) if root and target.is_relative_to(root) else target
    parts = [p.lower() for p in rel.parts]
    # Check NTFS alternate data stream syntax (e.g. .env::$DATA) and .git before allowlisting templates
    raw_name = target.name
    if ":" in raw_name:
        return True
    if ".git" in parts:
        return True
    name = raw_name.lower()
    if name in _ALLOWED_ENV_TEMPLATES:
        return False
    # Block secret files and any files inside secret-named ancestor directories
    for seg in parts:
        if any(fnmatch.fnmatch(seg, pat) for pat in _SECRET_FILE_PATTERNS):
            return True
    return False


def ensure_in_jail(raw_path: str, *, allow_secret: bool = False) -> tuple[Path, Path]:
    """Validate path sits inside an explicitly registered workspace root. Returns (resolved_path, root)."""
    roots = list_roots()
    if not roots:
        raise ValueError("No workspace roots are registered. Register an allowed directory first.")
    raw_str = str(raw_path or "")
    if ":" in Path(raw_str).name:
        raise ValueError("Access denied: NTFS alternate data streams are blocked.")
    target = Path(raw_str).expanduser().resolve()
    matched_root = None
    for r in roots:
        root_path = Path(r["path"]).resolve()
        if target == root_path or root_path in target.parents:
            matched_root = root_path
            break
    if matched_root is None:
        raise ValueError(f"Access denied: path '{target}' is outside all registered workspace roots.")
    if not allow_secret and is_secret_path(target, matched_root):
        raise ValueError(f"Access denied: '{target.name}' is blocked by the secret-file denylist.")
    return target, matched_root


def load_gitignore_patterns(root: Path) -> list[str]:
    gi = root / ".gitignore"
    if not gi.exists():
        return []
    pats = []
    for line in gi.read_text(encoding="utf-8", errors="ignore").splitlines():
        s = line.strip()
        if not s or s.startswith("#") or s.startswith("!"):
            continue
        pats.append(s.rstrip("/"))
    return pats


def is_ignored(path: Path, root: Path, patterns: list[str]) -> bool:
    rel_path = path.relative_to(root)
    rel_parts = rel_path.parts
    if any(part in _ALWAYS_SKIP_DIRS for part in rel_parts):
        return True
    if is_secret_path(path, root):
        return True
    rel = rel_path.as_posix()
    name = path.name
    for pat in patterns:
        if (
            fnmatch.fnmatch(rel, pat)
            or fnmatch.fnmatch(name, pat)
            or fnmatch.fnmatch(rel, f"**/{pat}")
            or fnmatch.fnmatch(rel, f"{pat}/*")
            or any(fnmatch.fnmatch(part, pat) for part in rel_parts[:-1])
        ):
            return True
    return False


def make_unified_diff(old_text: str, new_text: str, label: str) -> str:
    lines = difflib.unified_diff(
        old_text.splitlines(keepends=True),
        new_text.splitlines(keepends=True),
        fromfile=f"a/{label}",
        tofile=f"b/{label}",
    )
    diff = "".join(lines)
    return diff[:6000] if diff else "(no changes)"


_load_env_roots()
