"""Playwright E2E UI smoke test against built Frontend/dist or live VITE_URL."""
import http.server
import os
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
DIST_DIR = ROOT / "Frontend" / "dist"
CHROME_CANDIDATES = (
    os.getenv("BROWSER_EXECUTABLE_PATH", ""),
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
)


def _find_browser() -> str | None:
    for path in CHROME_CANDIDATES:
        if path and Path(path).is_file():
            return path
    return None


def main():
    base_url = os.getenv("E2E_BASE_URL", "").strip()
    httpd = None
    if not base_url:
        assert DIST_DIR.is_dir(), "Frontend/dist missing — run `npm --prefix Frontend run build` first."

        class _Handler(http.server.SimpleHTTPRequestHandler):
            def __init__(self, *args, **kwargs):
                super().__init__(*args, directory=str(DIST_DIR), **kwargs)

            def log_message(self, format, *args):
                return

        httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        base_url = f"http://127.0.0.1:{httpd.server_address[1]}"

    exec_path = _find_browser()
    try:
        with sync_playwright() as p:
            kwargs = {"headless": True}
            if exec_path:
                kwargs["executable_path"] = exec_path
            browser = p.chromium.launch(**kwargs)
            page = browser.new_page(viewport={"width": 1400, "height": 900})
            page.goto(base_url, wait_until="domcontentloaded", timeout=20_000)
            page.wait_for_timeout(1200)

            assert "ChatGun" in page.title() or "ChatGun" in page.content()
            # Navigate across key views in the primary nav rail
            for label in ("Dashboards", "Approvals", "Memory", "Playbooks", "MCP Servers", "Settings", "Chats"):
                btn = page.get_by_role("button", name=label, exact=True).first
                if btn.is_visible():
                    btn.click()
                    page.wait_for_timeout(250)
                    if label == "Playbooks":
                        sched_tab = page.get_by_role("button", name="Schedules").first
                        if sched_tab.is_visible():
                            sched_tab.click()
                            page.wait_for_timeout(250)
            browser.close()
        print(f"[OK] Playwright E2E smoke test passed against {base_url}")
    finally:
        if httpd:
            httpd.shutdown()


if __name__ == "__main__":
    main()
