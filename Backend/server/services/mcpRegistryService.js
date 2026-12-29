import McpServer from "../models/mcpServerSchema.js";
import { HttpError } from "../utils/httpError.js";
import ai from "./aiService.js";
import { getDecryptedSecret } from "./vault.js";

const SERVER_ID_RE = /^[a-z0-9][a-z0-9_-]{1,39}$/;

const BUILTINS = [
  {
    server_id: "tools",
    label: "Tools MCP",
    description: "Built-in PDF, DOCX, PPTX, and image generation server.",
    transport: "stdio",
    enabled: true,
    is_builtin: true,
    command: "python Backend/mcp-server/server.py",
    args: [],
    url: "",
    env_refs: [],
    header_refs: [],
  },
  {
    server_id: "mongodb",
    label: "MongoDB MCP",
    description: "Multi-profile Local + Atlas CRUD, schema drift, explain(), and Atlas Admin API.",
    transport: "stdio",
    enabled: true,
    is_builtin: true,
    command: "python Backend/mongodb-mcp-server/server.py",
    args: [],
    url: "",
    env_refs: [],
    header_refs: [],
  },
  {
    server_id: "sql",
    label: "DuckDB / SQL MCP",
    description: "DuckDB SQL over uploaded CSV/Excel/Parquet plus SQLite & PostgreSQL profiles with HITL writes.",
    transport: "stdio",
    enabled: true,
    is_builtin: true,
    command: "python Backend/sql-mcp-server/server.py",
    args: [],
    url: "",
    env_refs: [],
    header_refs: [],
  },
  {
    server_id: "github",
    label: "GitHub MCP",
    description: "Search code, PR diffs, issues, Actions logs (`AUTO`), and HITL-gated comments/issues/workflows/merges.",
    transport: "stdio",
    enabled: true,
    is_builtin: true,
    command: "python Backend/github-mcp-server/server.py",
    args: [],
    url: "",
    env_refs: [],
    header_refs: [],
  },
  {
    server_id: "workspace",
    label: "Workspace & Git MCP",
    description: "Path-jailed file search/read & git status/diff/log (`AUTO`), plus unified-diff HITL writes/commits/pushes.",
    transport: "stdio",
    enabled: true,
    is_builtin: true,
    command: "python Backend/workspace-mcp-server/server.py",
    args: [],
    url: "",
    env_refs: [],
    header_refs: [],
  },
  {
    server_id: "browser",
    label: "Playwright Browser MCP",
    description: "Isolated headless browser context (`AUTO` navigate/DOM/screenshots) with HITL form/upload/login/click & CAPTCHA stop.",
    transport: "stdio",
    enabled: true,
    is_builtin: true,
    command: "python Backend/browser-mcp-server/server.py",
    args: [],
    url: "",
    env_refs: [],
    header_refs: [],
  },
  {
    server_id: "web",
    label: "Web Search & Fetch MCP",
    description: "SSRF-guarded live docs/news search (Tavily/Brave/DuckDuckGo Instant) and readable page fetch (`AUTO`).",
    transport: "stdio",
    enabled: true,
    is_builtin: true,
    command: "python Backend/web-mcp-server/server.py",
    args: [],
    url: "",
    env_refs: [],
    header_refs: [],
  },
  {
    server_id: "comms",
    label: "Comms & Productivity MCP",
    description: "Gmail, Google Calendar, Notion & Slack via Vault OAuth tokens (`AUTO` reads/drafts, mandatory `HITL` sends/writes).",
    transport: "stdio",
    enabled: true,
    is_builtin: true,
    command: "python Backend/comms-mcp-server/server.py",
    args: [],
    url: "",
    env_refs: [],
    header_refs: [],
  },
  {
    server_id: "ltm",
    label: "Memory & Knowledge Graph MCP",
    description: "Optional read-only LTM search & graph-neighbor endpoint for ChatGun and external IDE MCP clients.",
    transport: "stdio",
    enabled: true,
    is_builtin: true,
    command: "python Backend/memory-mcp-server/server.py",
    args: [],
    url: "",
    env_refs: [],
    header_refs: [],
  },
];

const BUILTIN_IDS = new Set(BUILTINS.map((b) => b.server_id));

function formatServer(doc, liveStatus = null) {
  return {
    server_id: doc.serverId,
    label: doc.label,
    description: doc.description || "",
    transport: doc.transport,
    enabled: Boolean(doc.enabled),
    is_builtin: false,
    command: doc.command || "",
    args: doc.args || [],
    url: doc.url || "",
    env_refs: (doc.envRefs || []).map((r) => ({ key: r.key, vault_key: r.vaultKey })),
    header_refs: (doc.headerRefs || []).map((r) => ({ key: r.key, vault_key: r.vaultKey })),
    created_at: doc.createdAt,
    updated_at: doc.updatedAt,
    status: liveStatus || { connected: false, tool_count: null, latency_ms: null, last_error: null },
  };
}

function normalizeRefs(rawRefs) {
  if (!Array.isArray(rawRefs)) return [];
  return rawRefs
    .map((r) => ({
      key: String(r?.key || "").trim(),
      vaultKey: String(r?.vault_key || r?.vaultKey || "").trim(),
    }))
    .filter((r) => r.key && r.vaultKey)
    .slice(0, 20);
}

async function resolveRefs(userId, refs = []) {
  const resolved = {};
  for (const r of refs) {
    const val = await getDecryptedSecret(userId, r.vaultKey);
    if (val != null) resolved[r.key] = val;
  }
  return resolved;
}

async function fetchLiveStatuses() {
  try {
    const { data } = await ai.get("/mcp/status");
    return data?.servers || {};
  } catch {
    return {};
  }
}

function workerIdFor(userId, serverId) {
  if (BUILTIN_IDS.has(serverId)) return serverId;
  const ns = String(userId || "anon").toLowerCase().replace(/[^a-z0-9_-]/g, "_").slice(0, 48);
  return `${ns}__${serverId}`;
}

async function syncToAi(userId, doc) {
  const wid = workerIdFor(userId, doc.serverId);
  if (!doc.enabled) {
    try {
      await ai.delete(`/mcp/servers/${encodeURIComponent(wid)}`);
    } catch {
      // ignore if not registered yet
    }
    return;
  }
  const env = await resolveRefs(userId, doc.envRefs);
  const headers = await resolveRefs(userId, doc.headerRefs);
  await ai.post("/mcp/servers/register", {
    server_id: wid,
    transport: doc.transport,
    command: doc.command || "",
    args: doc.args || [],
    url: doc.url || "",
    env,
    headers,
    enabled: true,
  });
}

export async function listServers(userId) {
  const [docs, statuses] = await Promise.all([
    McpServer.find({ userId }).sort({ createdAt: 1 }),
    fetchLiveStatuses(),
  ]);
  const builtinList = BUILTINS.map((b) => ({
    ...b,
    status: statuses[b.server_id] || { connected: false, tool_count: null, latency_ms: null, last_error: null },
  }));
  const customList = docs.map((d) => formatServer(d, statuses[workerIdFor(userId, d.serverId)]));
  return [...builtinList, ...customList];
}

export async function createServer(userId, input = {}) {
  const serverId = String(input.server_id || "").trim().toLowerCase();
  if (!SERVER_ID_RE.test(serverId)) {
    throw new HttpError(400, "server_id must be 2-40 chars (lowercase letters, digits, '-' or '_').");
  }
  if (BUILTIN_IDS.has(serverId)) {
    throw new HttpError(409, `Server ID '${serverId}' is reserved for a built-in MCP server.`);
  }
  const transport = input.transport === "streamable_http" ? "streamable_http" : "stdio";
  if (transport === "stdio" && !String(input.command || "").trim()) {
    throw new HttpError(400, "command is required for stdio MCP servers.");
  }
  if (transport === "streamable_http" && !/^https?:\/\//i.test(String(input.url || "").trim())) {
    throw new HttpError(400, "A valid http:// or https:// url is required for streamable_http MCP servers.");
  }

  let doc;
  try {
    doc = await McpServer.create({
      serverId,
      userId,
      label: String(input.label || serverId).trim().slice(0, 80),
      description: String(input.description || "").trim().slice(0, 300),
      transport,
      enabled: input.enabled !== false,
      command: String(input.command || "").trim(),
      args: Array.isArray(input.args)
        ? input.args.map((a) => String(a)).filter(Boolean)
        : String(input.args || "").split(/\s+/).filter(Boolean),
      url: String(input.url || "").trim(),
      envRefs: normalizeRefs(input.env_refs),
      headerRefs: normalizeRefs(input.header_refs),
    });
  } catch (err) {
    if (err?.code === 11000) {
      throw new HttpError(409, `MCP server '${serverId}' already exists.`);
    }
    throw err;
  }

  if (doc.enabled) {
    try {
      await syncToAi(userId, doc);
    } catch (err) {
      console.warn("MCP register sync deferred:", err.message);
    }
  }
  return formatServer(doc);
}

export async function updateServer(userId, serverId, patch = {}) {
  const cleanId = String(serverId || "").trim().toLowerCase();
  if (BUILTIN_IDS.has(cleanId)) {
    throw new HttpError(400, "Built-in MCP servers cannot be edited.");
  }
  const doc = await McpServer.findOne({ userId, serverId: cleanId });
  if (!doc) throw new HttpError(404, "MCP server not found.");

  if (patch.label != null) doc.label = String(patch.label).trim().slice(0, 80) || doc.label;
  if (patch.description != null) doc.description = String(patch.description).trim().slice(0, 300);
  if (patch.transport === "stdio" || patch.transport === "streamable_http") doc.transport = patch.transport;
  if (typeof patch.enabled === "boolean") doc.enabled = patch.enabled;
  if (patch.command != null) doc.command = String(patch.command).trim();
  if (patch.args != null) {
    doc.args = Array.isArray(patch.args)
      ? patch.args.map((a) => String(a)).filter(Boolean)
      : String(patch.args).split(/\s+/).filter(Boolean);
  }
  if (patch.url != null) doc.url = String(patch.url).trim();
  if (patch.env_refs != null) doc.envRefs = normalizeRefs(patch.env_refs);
  if (patch.header_refs != null) doc.headerRefs = normalizeRefs(patch.header_refs);

  if (doc.transport === "stdio" && !String(doc.command || "").trim()) {
    throw new HttpError(400, "command is required for stdio MCP servers.");
  }
  if (doc.transport === "streamable_http" && !/^https?:\/\//i.test(String(doc.url || "").trim())) {
    throw new HttpError(400, "A valid http:// or https:// url is required for streamable_http MCP servers.");
  }

  await doc.save();
  try {
    await syncToAi(userId, doc);
  } catch (err) {
    console.warn("MCP update sync deferred:", err.message);
  }
  return formatServer(doc);
}

export async function deleteServer(userId, serverId) {
  const cleanId = String(serverId || "").trim().toLowerCase();
  if (BUILTIN_IDS.has(cleanId)) {
    throw new HttpError(400, "Built-in MCP servers cannot be deleted.");
  }
  const deleted = await McpServer.findOneAndDelete({ userId, serverId: cleanId });
  if (!deleted) throw new HttpError(404, "MCP server not found.");
  try {
    await ai.delete(`/mcp/servers/${encodeURIComponent(workerIdFor(userId, cleanId))}`);
  } catch {
    // ignore if absent in pool
  }
  return { deleted: true, server_id: cleanId };
}

async function ensureCustomSynced(userId, serverId) {
  if (BUILTIN_IDS.has(serverId)) return serverId;
  const doc = await McpServer.findOne({ userId, serverId });
  if (!doc) throw new HttpError(404, "MCP server not found.");
  if (!doc.enabled) {
    throw new HttpError(409, `MCP server '${serverId}' is disabled. Enable it first.`);
  }
  await syncToAi(userId, doc);
  return workerIdFor(userId, serverId);
}

export async function pingServer(userId, serverId) {
  const cleanId = String(serverId || "").trim().toLowerCase();
  const wid = await ensureCustomSynced(userId, cleanId);
  const { data } = await ai.post(`/mcp/servers/${encodeURIComponent(wid)}/ping`);
  return { ...data, server: cleanId };
}

export async function restartServer(userId, serverId) {
  const cleanId = String(serverId || "").trim().toLowerCase();
  const wid = await ensureCustomSynced(userId, cleanId);
  const { data } = await ai.post(`/mcp/servers/${encodeURIComponent(wid)}/restart`);
  return { ...data, server: cleanId };
}

export async function getServerTools(userId, serverId) {
  const cleanId = String(serverId || "").trim().toLowerCase();
  const wid = await ensureCustomSynced(userId, cleanId);
  const [toolsRes, polRes, auditRes] = await Promise.all([
    ai.get(`/mcp/servers/${encodeURIComponent(wid)}/tools`),
    ai.get("/db/policies", { params: { mcp_server: cleanId } }).catch(() => ({ data: { policies: [] } })),
    ai.get("/db/audit", { params: { mcp_server: cleanId, limit: 200, user_id: userId } }).catch(() => ({ data: { entries: [] } })),
  ]);

  const policies = polRes.data?.policies || [];
  const entries = auditRes.data?.entries || [];
  const usageByOp = {};
  for (const e of entries) {
    if (e.operation) usageByOp[e.operation] = (usageByOp[e.operation] || 0) + 1;
  }

  const tools = (toolsRes.data?.tools || []).map((t) => {
    const exact = policies.find((p) => p.tool_name === t.name && p.profile_id === "*");
    const wildcard = policies.find((p) => p.tool_name === "*" && p.profile_id === "*");
    return {
      ...t,
      policy_mode: exact?.mode || wildcard?.mode || "DEFAULT",
      policy_id: exact?.id || null,
      usage_count: usageByOp[t.name] || 0,
    };
  });
  return { server_id: cleanId, tools };
}

export async function getServerAudit(userId, serverId, limit = 20) {
  const cleanId = String(serverId || "").trim().toLowerCase();
  if (!BUILTIN_IDS.has(cleanId)) {
    const doc = await McpServer.findOne({ userId, serverId: cleanId }).select("_id");
    if (!doc) throw new HttpError(404, "MCP server not found.");
  }
  const { data } = await ai.get("/db/audit", {
    params: { mcp_server: cleanId, limit: Math.min(100, Math.max(1, limit)) },
  });
  return data?.entries || [];
}
