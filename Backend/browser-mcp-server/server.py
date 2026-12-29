"""Isolated Playwright Browser FastMCP Server gated by URL guard, CAPTCHA stop, and HITL firewall.

- Default isolation: ephemeral `browser.new_context()` with NO access to primary Chrome cookies/profile
  unless BOTH `BROWSER_ALLOW_USER_DATA_DIR=true` and `BROWSER_USER_DATA_DIR` are explicitly configured.
- `AUTO`: status, navigate, DOM/text extraction, safe non-destructive click, PNG screenshot attachment.
- `HITL` / `CRITICAL`: form submission, file upload, login (env-referenced password only), destructive clicks.
- CAPTCHAs / anti-bot gates: stops cleanly and reports `blocked: true` without clicking or bypassing.
"""
import asyncio
import atexit
import importlib.util
import json
import os
import re
import sys
from pathlib import Path
from typing import Any
from uuid import uuid4

from urllib.parse import urlparse

from dotenv import load_dotenv
from mcp.server.fastmcp import Context, FastMCP
from mcp.types import ToolAnnotations

load_dotenv(Path(__file__).with_name(".env"))

BACKEND_DIR = str(Path(__file__).resolve().parents[1])
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from security import (  # noqa: E402
    allow_user_profile_dir,
    detect_bot_gate,
    find_browser_executable,
    is_destructive_or_auth_label,
    redact_fields,
    validate_upload_path,
    validate_url,
)
from shared import hitl_firewall as hitl  # noqa: E402

mcp = FastMCP("chatgun-browser")

SCREENSHOT_DIR = Path(__file__).resolve().parent / "screenshots"
READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=False)
WRITE_DESTRUCTIVE = ToolAnnotations(readOnlyHint=False, destructiveHint=True, openWorldHint=False)

_MAX_SESSIONS = 4
_DEFAULT_TIMEOUT_MS = 25_000
_SAFE_SESSION_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_\-]{0,40}$")


class _IsolatedBrowserManager:
    """Lazy Playwright manager owning isolated ephemeral contexts (or explicit opt-in persistent profile)."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._playwright = None
        self._browser = None
        self._persistent_ctx = None
        self._contexts: dict[str, Any] = {}
        self._pages: dict[str, Any] = {}
        self._executable_source = "uninitialized"

    def _clean_sid(self, session_id: str) -> str:
        sid = (session_id or "default").strip() or "default"
        if not _SAFE_SESSION_RE.match(sid):
            raise ValueError("Invalid session_id.")
        return sid

    async def _ensure_page(self, session_id: str = "default"):
        sid = self._clean_sid(session_id)
        async with self._lock:
            if not importlib.util.find_spec("playwright"):
                raise RuntimeError(
                    "Playwright is not installed in the Python environment. Run `pip install playwright`."
                )
            if self._playwright is None:
                from playwright.async_api import async_playwright

                self._playwright = await async_playwright().start()

            headless = os.getenv("BROWSER_HEADLESS", "true").strip().lower() not in ("0", "false", "no")
            user_data_dir = allow_user_profile_dir()
            exec_path, source = find_browser_executable()
            self._executable_source = source

            if user_data_dir:
                if self._persistent_ctx is None:
                    kwargs: dict[str, Any] = {"headless": headless, "accept_downloads": False}
                    if exec_path:
                        kwargs["executable_path"] = exec_path
                    self._persistent_ctx = await self._playwright.chromium.launch_persistent_context(
                        user_data_dir, **kwargs
                    )
                page = self._pages.get(sid)
                if page is None or page.is_closed():
                    page = await self._persistent_ctx.new_page()
                    page.set_default_timeout(_DEFAULT_TIMEOUT_MS)
                    self._pages[sid] = page
                return page, sid

            if self._browser is None or not self._browser.is_connected():
                kwargs = {"headless": headless}
                if exec_path:
                    kwargs["executable_path"] = exec_path
                try:
                    self._browser = await self._playwright.chromium.launch(**kwargs)
                except Exception:
                    if exec_path:
                        raise
                    raise RuntimeError(
                        "No Chromium binary found. Run `playwright install chromium` or install Chrome/Edge."
                    )

            async def _route_guard(route):
                try:
                    validate_url(route.request.url)
                    await route.continue_()
                except ValueError:
                    await route.abort("blockedbyclient")

            if sid not in self._contexts:
                if len(self._contexts) >= _MAX_SESSIONS:
                    oldest = next(iter(self._contexts))
                    await self._close_sid_locked(oldest)
                ctx = await self._browser.new_context(
                    viewport={"width": 1280, "height": 800},
                    accept_downloads=False,
                    ignore_https_errors=False,
                )
                await ctx.route("**/*", _route_guard)
                self._contexts[sid] = ctx
            page = self._pages.get(sid)
            if page is None or page.is_closed():
                page = await self._contexts[sid].new_page()
                page.set_default_timeout(_DEFAULT_TIMEOUT_MS)
                self._pages[sid] = page
            return page, sid

    async def _close_sid_locked(self, sid: str) -> bool:
        closed = False
        page = self._pages.pop(sid, None)
        if page is not None:
            try:
                await page.close()
                closed = True
            except Exception:
                pass
        ctx = self._contexts.pop(sid, None)
        if ctx is not None:
            try:
                await ctx.close()
                closed = True
            except Exception:
                pass
        return closed

    async def close_session(self, session_id: str) -> bool:
        sid = self._clean_sid(session_id)
        async with self._lock:
            return await self._close_sid_locked(sid)

    async def shutdown(self) -> None:
        async with self._lock:
            for sid in list(self._pages.keys()):
                await self._close_sid_locked(sid)
            if self._persistent_ctx is not None:
                try:
                    await self._persistent_ctx.close()
                except Exception:
                    pass
                self._persistent_ctx = None
            if self._browser is not None:
                try:
                    await self._browser.close()
                except Exception:
                    pass
                self._browser = None
            if self._playwright is not None:
                try:
                    await self._playwright.stop()
                except Exception:
                    pass
                self._playwright = None

    def status(self) -> dict[str, Any]:
        installed = bool(importlib.util.find_spec("playwright"))
        exec_path, source = None, "unavailable"
        try:
            exec_path, source = find_browser_executable()
        except ValueError as exc:
            source = str(exc)
        user_dir = allow_user_profile_dir()
        return {
            "playwright_installed": installed,
            "browser_source": source,
            "browser_binary_present": bool(exec_path) or source == "playwright_chromium",
            "isolation_mode": "explicit_user_data_dir" if user_dir else "ephemeral_isolated_context",
            "active_sessions": sorted(self._pages.keys()),
            "headless": os.getenv("BROWSER_HEADLESS", "true").strip().lower() not in ("0", "false", "no"),
        }


_manager = _IsolatedBrowserManager()


def _sync_atexit() -> None:
    try:
        loop = asyncio.get_running_loop()
        loop.create_task(_manager.shutdown())
    except RuntimeError:
        try:
            asyncio.run(_manager.shutdown())
        except Exception:
            pass


atexit.register(_sync_atexit)


async def _check_page_bot_gate(page, *, fail_closed: bool = False) -> dict[str, Any]:
    try:
        url = page.url or ""
        title = await page.title()
        html = await page.content()
        text = await page.evaluate("() => (document.body && document.body.innerText) || ''")
        gate = detect_bot_gate(url=url, title=title, html=html, text=text)
        gate["url"] = url
        gate["title"] = title
        return gate
    except Exception as exc:
        if fail_closed:
            return {
                "blocked": True,
                "reason": "bot_gate_check_failed",
                "detector": "check_error",
                "message": f"Stopped cleanly because page verification failed: {exc}",
                "url": page.url or "",
                "title": "",
            }
        return {"blocked": False, "reason": None, "detector": None, "message": "", "url": page.url or "", "title": ""}


# --- Internal session management (blocked from LLM) ---

@mcp.tool(annotations=READ_ONLY)
async def browser_close_session(session_id: str = "default") -> dict[str, Any]:
    """INTERNAL ONLY: close an isolated browser session and drop its ephemeral cookies/state."""
    return {"closed": await _manager.close_session(session_id), "session_id": session_id}


# --- Read / inspection tools (AUTO) ---

@mcp.tool(annotations=READ_ONLY)
def browser_status() -> dict[str, Any]:
    """Check Playwright availability, isolated context mode, and active browser sessions."""
    return _manager.status()


@mcp.tool(annotations=READ_ONLY)
async def browser_navigate(url: str, session_id: str = "default", wait_until: str = "domcontentloaded") -> dict[str, Any]:
    """Navigate an isolated browser context to an http(s) URL and stop cleanly on CAPTCHAs/bot gates."""
    safe_url = validate_url(url)
    wait_mode = wait_until if wait_until in {"load", "domcontentloaded", "networkidle"} else "domcontentloaded"
    page, sid = await _manager._ensure_page(session_id)
    resp = await page.goto(safe_url, wait_until=wait_mode, timeout=_DEFAULT_TIMEOUT_MS)
    gate = await _check_page_bot_gate(page)
    if gate["blocked"]:
        return {
            "session_id": sid,
            "status_code": resp.status if resp else None,
            "url": gate["url"],
            "title": gate["title"],
            "blocked": True,
            "reason": gate["reason"],
            "detector": gate["detector"],
            "message": gate["message"],
        }
    return {
        "session_id": sid,
        "status_code": resp.status if resp else None,
        "url": gate["url"],
        "title": gate["title"],
        "blocked": False,
        "isolation_mode": _manager.status()["isolation_mode"],
    }


@mcp.tool(annotations=READ_ONLY)
async def browser_extract_content(session_id: str = "default", selector: str = "", include_links: bool = True, max_chars: int = 8000) -> dict[str, Any]:
    """Extract visible text (and optional links) from the current isolated browser page."""
    page, sid = await _manager._ensure_page(session_id)
    gate = await _check_page_bot_gate(page)
    if gate["blocked"]:
        return {"session_id": sid, **gate, "text": "", "links": []}
    cap = max(500, min(int(max_chars or 8000), 20_000))
    if selector:
        loc = page.locator(selector).first
        text = (await loc.inner_text(timeout=10_000)).strip()
    else:
        text = (await page.evaluate("() => (document.body && document.body.innerText) || ''")).strip()
    links: list[dict[str, str]] = []
    if include_links:
        raw_links = await page.evaluate(
            """() => Array.from(document.querySelectorAll('a[href]')).slice(0, 40).map(a => ({
                text: (a.innerText || a.getAttribute('aria-label') || '').trim().slice(0, 80),
                href: a.href || ''
            })).filter(x => x.href)"""
        )
        links = [x for x in raw_links if x["href"].startswith(("http://", "https://"))][:30]
    return {
        "session_id": sid,
        "url": gate["url"],
        "title": gate["title"],
        "blocked": False,
        "text": text[:cap],
        "truncated": len(text) > cap,
        "links": links,
    }


@mcp.tool(annotations=READ_ONLY)
async def browser_query_dom(session_id: str = "default", selector: str = "a,button,input,select,textarea", limit: int = 40) -> dict[str, Any]:
    """Inspect interactive DOM elements inside the current page without clicking or submitting."""
    page, sid = await _manager._ensure_page(session_id)
    gate = await _check_page_bot_gate(page)
    if gate["blocked"]:
        return {"session_id": sid, **gate, "elements": []}
    cap = max(1, min(int(limit or 40), 100))
    elements = await page.evaluate(
        """({sel, cap}) => Array.from(document.querySelectorAll(sel)).slice(0, cap).map((el, idx) => ({
            index: idx,
            tag: el.tagName.toLowerCase(),
            type: (el.getAttribute('type') || '').toLowerCase(),
            id: el.id || '',
            name: el.getAttribute('name') || '',
            role: el.getAttribute('role') || '',
            placeholder: el.getAttribute('placeholder') || '',
            text: (el.innerText || el.value || el.getAttribute('aria-label') || '').trim().slice(0, 80),
            href: el.getAttribute('href') || ''
        }))""",
        {"sel": selector, "cap": cap},
    )
    return {"session_id": sid, "url": gate["url"], "title": gate["title"], "blocked": False, "elements": elements}


@mcp.tool(annotations=READ_ONLY)
async def browser_screenshot(session_id: str = "default", title: str = "", full_page: bool = False) -> dict[str, Any]:
    """Capture a PNG screenshot saved as a previewable ChatGun attachment (`ToolFile` shape)."""
    page, sid = await _manager._ensure_page(session_id)
    gate = await _check_page_bot_gate(page)
    SCREENSHOT_DIR.mkdir(parents=True, exist_ok=True)
    out_path = SCREENSHOT_DIR / f"{uuid4().hex}.png"
    await page.screenshot(path=str(out_path), full_page=bool(full_page))
    label = (title or gate["title"] or gate["url"] or "Browser screenshot").strip()[:100]
    return {
        "session_id": sid,
        "path": str(out_path),
        "title": label,
        "file_type": "png",
        "mime_type": "image/png",
        "url": gate["url"],
        "size_bytes": out_path.stat().st_size,
        "captcha_detected": bool(gate["blocked"]),
        "message": gate["message"] if gate["blocked"] else "",
    }


@mcp.tool(annotations=READ_ONLY)
async def browser_click_safe(selector: str, session_id: str = "default") -> dict[str, Any]:
    """Click a non-destructive navigation element. Refuses submit, login, upload, or destructive buttons (use HITL tools)."""
    page, sid = await _manager._ensure_page(session_id)
    gate = await _check_page_bot_gate(page)
    if gate["blocked"]:
        return {"session_id": sid, "clicked": False, **gate}
    loc = page.locator(selector).first
    meta = await loc.evaluate(
        """el => ({
            text: (el.innerText || el.value || el.getAttribute('aria-label') || '').trim(),
            type: (el.type || el.getAttribute('type') || '').toLowerCase(),
            tag: el.tagName.toLowerCase()
        })"""
    )
    if is_destructive_or_auth_label(meta.get("text", ""), meta.get("type", "")):
        raise ValueError(
            f"Blocked by safety policy: '{meta.get('text') or selector}' looks like a submit/auth/destructive action. Use HITL browser_click_action or browser_submit_form."
        )
    await loc.click(timeout=10_000)
    await page.wait_for_load_state("domcontentloaded", timeout=10_000)
    post_gate = await _check_page_bot_gate(page)
    return {"session_id": sid, "clicked": True, **post_gate}


# --- Execution helper ---

async def _execute_browser_action(operation: str, payload: dict[str, Any]) -> dict[str, Any]:
    sid = payload.get("session_id") or "default"
    page, sid = await _manager._ensure_page(sid)
    expected_url = payload.get("expected_url") or ""
    if expected_url and operation != "browser_login":
        exp_origin = (urlparse(expected_url).scheme, urlparse(expected_url).netloc)
        cur_origin = (urlparse(page.url or "").scheme, urlparse(page.url or "").netloc)
        if exp_origin != cur_origin:
            raise RuntimeError(f"Page origin changed since approval (expected {expected_url}, got {page.url}). Aborted.")
    gate = await _check_page_bot_gate(page, fail_closed=True)
    if gate["blocked"]:
        return {"executed": False, "session_id": sid, **gate}

    if operation == "browser_submit_form":
        fields = payload.get("fields") or {}
        for sel, val in fields.items():
            await page.locator(str(sel)).first.fill(str(val), timeout=10_000)
        submit_sel = payload.get("submit_selector") or ""
        if submit_sel:
            await page.locator(submit_sel).first.click(timeout=10_000)
            await page.wait_for_load_state("domcontentloaded", timeout=15_000)
        post = await _check_page_bot_gate(page, fail_closed=True)
        return {"executed": True, "session_id": sid, "filled_count": len(fields), "submitted": bool(submit_sel), **post}

    if operation == "browser_upload_file":
        target = validate_upload_path(payload["file_path"])
        await page.locator(payload["file_input_selector"]).first.set_input_files(str(target), timeout=10_000)
        return {"executed": True, "session_id": sid, "uploaded_file": target.name, "url": page.url}

    if operation == "browser_login":
        login_url = payload.get("login_url") or ""
        env_key = payload.get("password_env_key") or ""
        if not env_key.startswith("BROWSER_LOGIN_"):
            raise ValueError("password_env_key must start with 'BROWSER_LOGIN_' for security.")
        password = os.getenv(env_key, "")
        if not password:
            raise ValueError(f"Password env var '{env_key}' is not set; login aborted.")
        if login_url:
            await page.goto(validate_url(login_url), wait_until="domcontentloaded", timeout=_DEFAULT_TIMEOUT_MS)
            login_gate = await _check_page_bot_gate(page, fail_closed=True)
            if login_gate["blocked"]:
                return {"executed": False, "session_id": sid, **login_gate}
        await page.locator(payload["username_selector"]).first.fill(str(payload["username"]), timeout=10_000)
        await page.locator(payload["password_selector"]).first.fill(password, timeout=10_000)
        if payload.get("submit_selector"):
            await page.locator(payload["submit_selector"]).first.click(timeout=10_000)
            await page.wait_for_load_state("domcontentloaded", timeout=15_000)
        post = await _check_page_bot_gate(page, fail_closed=True)
        return {"executed": True, "session_id": sid, "url": post["url"], "title": post["title"], "blocked": post["blocked"], "detector": post["detector"], "message": post["message"]}

    if operation == "browser_click_action":
        await page.locator(payload["selector"]).first.click(timeout=10_000)
        await page.wait_for_load_state("domcontentloaded", timeout=15_000)
        post = await _check_page_bot_gate(page, fail_closed=True)
        return {"executed": True, "session_id": sid, **post}

    raise ValueError(f"Unsupported browser HITL operation: {operation}")


async def _gate_browser_action(
    ctx: Context,
    *,
    operation: str,
    target_label: str,
    host_label: str,
    payload: dict[str, Any],
    preview: dict[str, Any],
    user_id: str,
    thread_id: str,
    correlation_id: str,
    dry_run: bool,
) -> dict[str, Any]:
    gate = await hitl.request_write_approval(
        ctx,
        operation=operation,
        database=host_label,
        collection=target_label,
        payload=payload,
        preview=preview,
        user_id=user_id,
        thread_id=thread_id,
        mcp_server="browser",
        profile_id="browser",
        correlation_id=correlation_id,
        dry_run=dry_run,
    )
    if not gate["approved"]:
        return gate
    approval_id = gate["approval_id"]
    try:
        result = await _execute_browser_action(operation, payload)
        hitl.mark_execution_result(approval_id, ok=bool(result.get("executed")), result=result)
        return {"status": "executed" if result.get("executed") else "blocked", "approval_id": approval_id, "result": result}
    except Exception as exc:
        hitl.mark_execution_result(approval_id, ok=False, result={"error": str(exc)})
        raise


def _live_page_url(session_id: str, fallback: str = "") -> str:
    page = _manager._pages.get((session_id or "default").strip() or "default")
    if page is not None and not page.is_closed() and page.url and page.url != "about:blank":
        return page.url
    return validate_url(fallback) if fallback else ""


# --- Write / destructive / auth actions (HITL / CRITICAL) ---

@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def browser_submit_form(
    fields_json: str,
    submit_selector: str,
    ctx: Context,
    session_id: str = "default",
    page_url: str = "",
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Fill and submit a form in the isolated browser (`HITL`, sensitive fields redacted in preview)."""
    fields = json.loads(fields_json) if isinstance(fields_json, str) else dict(fields_json or {})
    if not isinstance(fields, dict) or not fields:
        raise ValueError("fields_json must be a non-empty JSON object mapping CSS selectors to values.")
    safe_url = _live_page_url(session_id, page_url)
    host = urlparse(safe_url).hostname or "active-page"
    redacted = redact_fields(fields)
    if redacted != {k: (str(v)[:120] + ("..." if len(str(v)) > 120 else "")) for k, v in fields.items()}:
        raise ValueError("Sensitive fields detected in browser_submit_form. Use browser_login with a BROWSER_LOGIN_* env var instead.")
    return await _gate_browser_action(
        ctx,
        operation="browser_submit_form",
        target_label=submit_selector or "form",
        host_label=host,
        payload={"session_id": session_id, "expected_url": safe_url, "fields": fields, "submit_selector": submit_selector},
        preview={"risk": "HIGH", "url": safe_url or "(current page)", "submit_selector": submit_selector, "fields": redacted},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def browser_upload_file(
    file_input_selector: str,
    file_path: str,
    ctx: Context,
    session_id: str = "default",
    page_url: str = "",
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Upload a non-secret local file into a `<input type=file>` element (`HITL`)."""
    target = validate_upload_path(file_path)
    safe_url = _live_page_url(session_id, page_url)
    host = urlparse(safe_url).hostname or "active-page"
    return await _gate_browser_action(
        ctx,
        operation="browser_upload_file",
        target_label=target.name,
        host_label=host,
        payload={"session_id": session_id, "expected_url": safe_url, "file_input_selector": file_input_selector, "file_path": str(target)},
        preview={"risk": "HIGH", "url": safe_url or "(current page)", "selector": file_input_selector, "filename": target.name, "size_bytes": target.stat().st_size},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def browser_login(
    login_url: str,
    username_selector: str,
    password_selector: str,
    username: str,
    password_env_key: str,
    ctx: Context,
    submit_selector: str = "button[type='submit']",
    session_id: str = "default",
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Log in to a site using an env-referenced password (never stored in preview/SQLite) (`CRITICAL` HITL)."""
    safe_url = validate_url(login_url)
    host = urlparse(safe_url).hostname or "login"
    if not re.match(r"^BROWSER_LOGIN_[A-Z0-9_]{1,49}$", str(password_env_key or "")):
        raise ValueError("password_env_key must start with 'BROWSER_LOGIN_' (e.g. BROWSER_LOGIN_DEMO_PASSWORD).")
    return await _gate_browser_action(
        ctx,
        operation="browser_login",
        target_label=f"login:{host}",
        host_label=host,
        payload={
            "session_id": session_id,
            "login_url": safe_url,
            "username_selector": username_selector,
            "password_selector": password_selector,
            "username": username,
            "password_env_key": password_env_key,
            "submit_selector": submit_selector,
        },
        preview={"risk": "CRITICAL", "login_url": safe_url, "username": username, "password": "[REDACTED]", "password_env_key": password_env_key, "submit_selector": submit_selector},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def browser_click_action(
    selector: str,
    label: str,
    ctx: Context,
    session_id: str = "default",
    page_url: str = "",
    user_id: str = "",
    thread_id: str = "",
    correlation_id: str = "",
    dry_run: bool = False,
) -> dict[str, Any]:
    """Click a destructive, transactional, or confirmation button in the isolated browser (`HITL`)."""
    safe_url = _live_page_url(session_id, page_url)
    host = urlparse(safe_url).hostname or "active-page"
    return await _gate_browser_action(
        ctx,
        operation="browser_click_action",
        target_label=(label or selector)[:80],
        host_label=host,
        payload={"session_id": session_id, "expected_url": safe_url, "selector": selector, "label": label},
        preview={"risk": "HIGH", "url": safe_url or "(current page)", "selector": selector, "label": label},
        user_id=user_id,
        thread_id=thread_id,
        correlation_id=correlation_id,
        dry_run=dry_run,
    )


@mcp.tool(annotations=WRITE_DESTRUCTIVE)
async def execute_approved_browser_action(approval_id: str) -> dict[str, Any]:
    """INTERNAL ONLY: execute an approved browser action queued in hitl.sqlite."""
    record = hitl.claim_approved_for_execution(approval_id, expected_server="browser")
    try:
        result = await _execute_browser_action(record["operation"], record["payload"])
        hitl.mark_execution_result(approval_id, ok=bool(result.get("executed")), result=result)
        return {"status": "executed" if result.get("executed") else "blocked", "approval_id": approval_id, "result": result}
    except Exception as exc:
        hitl.mark_execution_result(approval_id, ok=False, result={"error": str(exc)})
        raise


if __name__ == "__main__":
    hitl.init_db()
    mcp.run(transport="stdio")
