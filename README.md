# ChatGun

ChatGun is a local-first AI workspace built with a React/Vite UI, an Express gateway (Auth, Encrypted Secrets Vault, Playbooks, Schedules, Files), a FastAPI + LangGraph AI service (Multi-Step Planner, Hybrid RAG, Long-Term Memory, Model Router), and **9 built-in FastMCP servers** gated behind a unified **Human-in-the-Loop (HITL) Action Firewall**.

---

## Architecture

```mermaid
flowchart LR
  UI["React + Vite Frontend (5173 / 8080)"] -->|REST + SSE| GW["Express Gateway (3000)"]
  GW --> MONGO["MongoDB (Threads, Files, LTM, Playbooks, Schedules, Vault)"]
  GW --> CLOUD["Cloudinary / Local Disk Storage"]
  GW --> AI["FastAPI + LangGraph AI Service (8000)"]
  AI --> ROUTER["Model Router (Gemini / OpenAI / Anthropic / Ollama / LM Studio)"]
  AI --> RAG["Hybrid RAG (Chroma + SQLite FTS5 + DuckDB)"]
  AI --> HITL["HITL Action Firewall (hitl.sqlite + Rollback Snapshots)"]
  AI --> MCP["Persistent MCP Pool (9 Built-In + Custom stdio/HTTP)"]
```

### Built-In MCP Servers (9)
| Server ID | Purpose | Policy Default |
|---|---|---|
| `tools` | PDF, DOCX, PPTX, and image generation | `AUTO` |
| `mongodb` | Multi-profile Local + Atlas CRUD, schema drift, `explain()`, Atlas Admin API | Reads `AUTO`, Writes `HITL` / `CRITICAL` |
| `sql` | DuckDB (CSV/Excel/Parquet), SQLite, PostgreSQL with URI masking | Reads `AUTO`, Writes `HITL` / `CRITICAL` |
| `github` | Search code, PR diffs, issues, Actions logs, comments, merges | Reads `AUTO`, Writes `HITL` / `CRITICAL` |
| `workspace` | Path-jailed tree/search/read, git status/diff/log, patch/commit/push | Reads `AUTO`, Writes `HITL` / `CRITICAL` |
| `browser` | Isolated Playwright context, DOM/text/screenshot, CAPTCHA stop | Inspect `AUTO`, Form/Login/Upload/Click `HITL` |
| `web` | SSRF-guarded Web Search (Tavily/Brave/DDG Instant) & Fetch | `AUTO` |
| `comms` | Gmail, Google Calendar, Notion & Slack via Vault OAuth tokens | Reads/Drafts `AUTO`, Sends/Writes `HITL` |
| `ltm` | Read-only Long-Term Memory & Knowledge Graph endpoint | `AUTO` (read-only default) |

---

## Native Windows Setup (Recommended for Local Dev)

### Prerequisites
- Conda environment named `virtual` (Python 3.11+)
- Node.js 20+
- Local MongoDB on `127.0.0.1:27017` (or a MongoDB Atlas URI)

### Configure `.env` Files
- `Backend/Ai-services/.env`: set `GOOGLE_API_KEY`, `INTERNAL_API_KEY` (must match gateway).
- `Backend/server/.env`: set `MONGO_URI`, `AI_SERVICE_URL=http://127.0.0.1:8000`, `INTERNAL_API_KEY`, and optionally `AUTH_MODE=dev` (default) or `AUTH_MODE=required`, `VAULT_MASTER_KEY`, and Cloudinary keys (`STORAGE_PROVIDER=local_disk` works offline).

### Run Everything
```powershell
.\start.ps1 -CheckOnly          # verify Python, Node, MongoDB, .env keys & ports
.\start.ps1                     # launch AI Service + Express + Vite (logs streamed in terminal)
.\start.ps1 -SeparateWindows    # launch 3 visible PowerShell windows
```

- Frontend UI: http://localhost:5173
- Express Gateway: http://localhost:3000
- AI Service docs: http://127.0.0.1:8000/docs

---

## Optional Docker Compose Deployment

```bash
# Core stack (MongoDB, MinIO, AI Service, Express Gateway, Nginx Frontend on :8080)
docker compose up --build

# Include optional local Ollama container
docker compose --profile local-ai up --build
```

Nginx serves the frontend at `http://localhost:8080` and proxies `/api/*` directly to Express with SSE buffering disabled.

---

## MongoDB Atlas Setup Guide

1. Open **Settings → Encrypted Secrets Vault** and store your Atlas connection string (category: `mongodb`).
2. Add a new profile in the header **DB Profile Switcher** referencing that Vault secret (`env: staging` or `prod`).
3. Production profiles support **timed write locks** (explicit unlock with confirmation).
4. Optional **Atlas Admin API**: save `ATLAS_PUBLIC_KEY`, `ATLAS_PRIVATE_KEY`, and `ATLAS_PROJECT_ID` in the Vault (category: `atlas_api`).

---

## Privacy-Routed Local-Only AI (Ollama / LM Studio)

Configure in `Backend/Ai-services/.env`:
```env
LLM_PROVIDER=gemini                   # gemini | openai | anthropic | ollama | lmstudio
OLLAMA_BASE_URL=http://127.0.0.1:11434
OLLAMA_CHAT_MODEL=llama3.1:8b
OLLAMA_EMBED_MODEL=nomic-embed-text
LOCAL_DEFAULT_PROVIDER=ollama
```

- Toggle the **Privacy Shield badge** in the composer toolbar (`☁ Gemini` ↔ `🔒 Local Ollama — data stays on device`).
- In **hard `local_only` mode**, ChatGun refuses to fall back to any cloud LLM or embedding endpoint if Ollama/LM Studio is offline, and skips cloud LTM extraction.

---

## Extending with Custom MCP Servers

1. Open **MCP Servers** in the sidebar.
2. Add either a local **`stdio`** command or a remote hosted **`streamable_http`** endpoint (e.g., official vendor MCP servers).
3. Reference encrypted Vault keys for `env` or `headers` — decrypted values never appear in API responses or logs.
4. Inspect discovered tool schemas, ping latency, restart workers, and set per-tool Firewall policies (`AUTO` / `HITL` / `CRITICAL` / `BLOCKED`).

---

## Running Automated Tests

```powershell
# Python unit & security tests
C:\Users\KAILASH\anaconda3\envs\virtual\python.exe -m pytest Backend\tests\test_chatgun.py -v

# Express Gateway tests (Auth, Vault AES-256-GCM, Memories, Playbooks, Schedules, CSP)
npm --prefix Backend\server test

# Frontend lint & production build
npm --prefix Frontend run lint
npm --prefix Frontend run build

# Playwright E2E UI smoke test (against built Frontend/dist or E2E_BASE_URL)
C:\Users\KAILASH\anaconda3\envs\virtual\python.exe Backend\tests\e2e_playwright.py
```

---

## Security Highlights
- **HITL Action Firewall:** Risk classification (`LOW`/`MEDIUM`/`HIGH`/`CRITICAL`), typed `confirm_id` for `CRITICAL` actions, unified diffs & recipient previews, rollback snapshots, per-user ownership enforcement, and CSV formula-injection neutralization.
- **Secret Protection:** AES-256-GCM Vault, timing-safe `INTERNAL_API_KEY` (fails closed when unset), secret-file denylist in Workspace/Browser/Comms, `BROWSER_LOGIN_*` env prefix guard, token redaction in traces & logs, CI secret-scan job.
- **Web & Browser Safety:** DNS-resolved SSRF guards blocking metadata hosts, IPv4-mapped IPv6, and private/loopback IPs by default; isolated browser contexts; clean stop on CAPTCHAs/anti-bot gates.
- **Prompt-Injection Hardening:** Untrusted RAG/web/MCP/DB content is delimited with closing-tag escaping and explicit untrusted-data system instructions.
- **HTTP Hardening:** Strict CORS allowlist, CSP + `X-Frame-Options: DENY` + `X-Content-Type-Options: nosniff`, and sliding-window rate limiting on `/api/*` and `/api/auth/*`.
