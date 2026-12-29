"""SSRF-safe Web Search & Fetch FastMCP Server (`AUTO` read-only grounding)."""
import ipaddress
import os
import re
import socket
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import quote_plus, urljoin, urlparse

import requests
from dotenv import load_dotenv
from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations

load_dotenv(Path(__file__).with_name(".env"))

mcp = FastMCP("chatgun-web")

READ_ONLY = ToolAnnotations(readOnlyHint=True, destructiveHint=False, openWorldHint=True)
TIMEOUT_S = 15
MAX_FETCH_BYTES = 2 * 1024 * 1024
MAX_REDIRECTS = 5
_BLOCKED_HOSTS = frozenset({"169.254.169.254", "metadata.google.internal", "metadata.goog", "100.100.100.200", "fd00:ec2::254"})
_USER_AGENT = "ChatGun-WebMCP/1.0 (+read-only)"


def _check_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address, host: str) -> None:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    if str(ip) in _BLOCKED_HOSTS:
        raise ValueError(f"Blocked metadata host: {host}")
    if ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
        raise ValueError(f"Blocked restricted IP: {host}")
    block_private = os.getenv("WEB_ALLOW_PRIVATE_IPS", "false").strip().lower() not in ("1", "true", "yes")
    if block_private and (ip.is_private or ip.is_loopback):
        raise ValueError(f"Blocked private/loopback IP: {host}")


def validate_url(raw_url: str) -> str:
    url = str(raw_url or "").strip()
    parsed = urlparse(url)
    scheme = (parsed.scheme or "").lower()
    if scheme not in {"http", "https"}:
        raise ValueError(f"Blocked URL scheme '{scheme or 'none'}'. Only http:// and https:// are allowed.")
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host:
        raise ValueError("URL is missing a hostname.")
    if host in _BLOCKED_HOSTS:
        raise ValueError(f"Blocked metadata host: {host}")
    try:
        _check_ip(ipaddress.ip_address(host), host)
        return url
    except ValueError as exc:
        if str(exc).startswith("Blocked "):
            raise
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if scheme == "https" else 80), proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise ValueError(f"Could not resolve hostname '{host}': {exc}") from exc
    for info in infos:
        _check_ip(ipaddress.ip_address(info[4][0]), host)
    return url


class _TextExtractor(HTMLParser):
    _SKIP = frozenset({"script", "style", "noscript", "svg"})

    def __init__(self) -> None:
        super().__init__()
        self._skip_depth = 0
        self._in_title = False
        self.title_parts: list[str] = []
        self.text_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in self._SKIP:
            self._skip_depth += 1
        elif t == "title":
            self._in_title = True
        elif t in {"p", "br", "div", "li", "h1", "h2", "h3", "h4", "tr"}:
            self.text_parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in self._SKIP and self._skip_depth > 0:
            self._skip_depth -= 1
        elif t == "title":
            self._in_title = False

    def handle_data(self, data: str) -> None:
        if self._skip_depth > 0:
            return
        if self._in_title:
            self.title_parts.append(data)
        self.text_parts.append(data)


def _html_to_text(raw_html: str) -> tuple[str, str]:
    parser = _TextExtractor()
    parser.feed(raw_html)
    title = re.sub(r"\s+", " ", "".join(parser.title_parts)).strip()
    text = re.sub(r"[ \t]+", " ", "".join(parser.text_parts))
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return title, text


def _safe_get(url: str) -> tuple[str, str, bytes]:
    cur = validate_url(url)
    for _ in range(MAX_REDIRECTS + 1):
        resp = requests.get(
            cur,
            headers={"User-Agent": _USER_AGENT, "Accept": "text/html,text/plain,application/json;q=0.9,*/*;q=0.5"},
            timeout=TIMEOUT_S,
            allow_redirects=False,
            stream=True,
        )
        if resp.is_redirect and resp.headers.get("location"):
            next_url = urljoin(cur, resp.headers["location"])
            resp.close()
            cur = validate_url(next_url)
            continue
        if resp.status_code >= 400:
            code = resp.status_code
            resp.close()
            raise RuntimeError(f"HTTP {code} fetching {cur}")
        chunks: list[bytes] = []
        total = 0
        try:
            for chunk in resp.iter_content(chunk_size=16384):
                if not chunk:
                    continue
                total += len(chunk)
                if total > MAX_FETCH_BYTES:
                    break
                chunks.append(chunk)
            ctype = (resp.headers.get("Content-Type") or "text/plain").split(";")[0].strip().lower()
        finally:
            resp.close()
        return cur, ctype, b"".join(chunks)
    raise RuntimeError(f"Too many redirects fetching {url}")


def _search_tavily(query: str, max_results: int, key: str) -> dict[str, Any]:
    resp = requests.post(
        "https://api.tavily.com/search",
        json={"api_key": key, "query": query, "max_results": max_results, "include_answer": False},
        timeout=TIMEOUT_S,
    )
    resp.raise_for_status()
    data = resp.json()
    return {
        "provider": "tavily",
        "query": query,
        "results": [
            {
                "title": r.get("title", ""),
                "url": r.get("url", ""),
                "snippet": str(r.get("content") or "")[:400],
            }
            for r in (data.get("results") or [])[:max_results]
        ],
    }


def _search_brave(query: str, max_results: int, key: str) -> dict[str, Any]:
    resp = requests.get(
        "https://api.search.brave.com/res/v1/web/search",
        headers={"X-Subscription-Token": key, "Accept": "application/json"},
        params={"q": query, "count": max_results},
        timeout=TIMEOUT_S,
    )
    resp.raise_for_status()
    web_items = ((resp.json().get("web") or {}).get("results")) or []
    return {
        "provider": "brave",
        "query": query,
        "results": [
            {
                "title": r.get("title", ""),
                "url": r.get("url", ""),
                "snippet": str(r.get("description") or "")[:400],
            }
            for r in web_items[:max_results]
        ],
    }


def _search_ddg_instant(query: str, max_results: int) -> dict[str, Any]:
    resp = requests.get(
        f"https://api.duckduckgo.com/?q={quote_plus(query)}&format=json&no_redirect=1&no_html=1",
        headers={"User-Agent": _USER_AGENT},
        timeout=TIMEOUT_S,
    )
    resp.raise_for_status()
    data = resp.json()
    results: list[dict[str, str]] = []
    if data.get("AbstractText") and data.get("AbstractURL"):
        results.append({
            "title": str(data.get("Heading") or query),
            "url": str(data["AbstractURL"]),
            "snippet": str(data["AbstractText"])[:400],
        })
    for topic in data.get("RelatedTopics") or []:
        if len(results) >= max_results:
            break
        if isinstance(topic, dict) and topic.get("FirstURL") and topic.get("Text"):
            results.append({
                "title": str(topic["Text"])[:80],
                "url": str(topic["FirstURL"]),
                "snippet": str(topic["Text"])[:400],
            })
    return {"provider": "duckduckgo_instant", "query": query, "results": results[:max_results]}


@mcp.tool(annotations=READ_ONLY)
def web_search_status() -> dict[str, Any]:
    """Report active web search provider (Tavily, Brave, or DuckDuckGo Instant fallback)."""
    if (os.getenv("TAVILY_API_KEY") or "").strip():
        provider = "tavily"
    elif (os.getenv("BRAVE_API_KEY") or "").strip():
        provider = "brave"
    else:
        provider = "duckduckgo_instant"
    return {"provider": provider, "ssrf_guard": True, "max_fetch_bytes": MAX_FETCH_BYTES}


@mcp.tool(annotations=READ_ONLY)
def web_search(query: str, max_results: int = 8) -> dict[str, Any]:
    """Search live web docs/news (`AUTO`). Uses Tavily/Brave if configured, else DuckDuckGo Instant API."""
    q = str(query or "").strip()
    if not q:
        raise ValueError("query is required.")
    cap = max(1, min(int(max_results or 8), 15))
    tavily_key = (os.getenv("TAVILY_API_KEY") or "").strip()
    if tavily_key:
        return _search_tavily(q, cap, tavily_key)
    brave_key = (os.getenv("BRAVE_API_KEY") or "").strip()
    if brave_key:
        return _search_brave(q, cap, brave_key)
    return _search_ddg_instant(q, cap)


@mcp.tool(annotations=READ_ONLY)
def web_fetch(url: str, max_chars: int = 8000) -> dict[str, Any]:
    """Fetch and extract readable text from an http(s) URL (`AUTO`, SSRF-guarded)."""
    final_url, ctype, raw = _safe_get(url)
    cap = max(500, min(int(max_chars or 8000), 20_000))
    body = raw.decode("utf-8", errors="replace")
    if "html" in ctype:
        title, text = _html_to_text(body)
    else:
        title, text = "", body.strip()
    return {
        "url": final_url,
        "content_type": ctype,
        "title": title,
        "text": text[:cap],
        "truncated": len(text) > cap,
    }


if __name__ == "__main__":
    mcp.run(transport="stdio")
