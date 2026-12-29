import axios from "axios";

export const SERVER_URL = (
  import.meta.env.VITE_SERVER_URL || "http://localhost:3000"
).replace(/\/+$/, "");

const api = axios.create({
  baseURL: SERVER_URL,
  timeout: 180000,
  withCredentials: true,
});

let accessToken = "";
let refreshPromise = null;
let authExpiredListener = null;

export function setAccessToken(token) {
  accessToken = token || "";
}

export function onAuthExpired(listener) {
  authExpiredListener = listener;
}

api.interceptors.request.use((config) => {
  if (accessToken) {
    config.headers = config.headers || {};
    config.headers.Authorization = `Bearer ${accessToken}`;
  }
  return config;
});

async function refreshAccessToken() {
  if (!refreshPromise) {
    refreshPromise = axios
      .post(`${SERVER_URL}/api/auth/refresh`, {}, { withCredentials: true })
      .then((res) => {
        const next = res.data?.access_token || "";
        setAccessToken(next);
        return next;
      })
      .catch(() => {
        setAccessToken("");
        return "";
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;
    const url = original?.url || "";
    const isAuthRoute = url.includes("/api/auth/login") || url.includes("/api/auth/register") || url.includes("/api/auth/refresh");
    if (error.response?.status === 401 && original && !original._retried && !isAuthRoute) {
      original._retried = true;
      const nextToken = await refreshAccessToken();
      if (nextToken) {
        original.headers = original.headers || {};
        original.headers.Authorization = `Bearer ${nextToken}`;
        return api(original);
      }
      authExpiredListener?.();
    }
    return Promise.reject(error);
  }
);

const flowListeners = new Set();
let flowLogs = [];

function emitFlowLog(entry) {
  flowLogs = [entry, ...flowLogs].slice(0, 40);
  flowListeners.forEach((fn) => fn(flowLogs));
}

export function subscribeFlowLogs(listener) {
  flowListeners.add(listener);
  listener(flowLogs);
  return () => flowListeners.delete(listener);
}

export function clearFlowLogs() {
  flowLogs = [];
  flowListeners.forEach((fn) => fn(flowLogs));
}

function summarizeApiEvent(method, url, data) {
  if (url.startsWith("/api/chat") && data?.debug_flow) {
    const f = data.debug_flow;
    const parts = [
      `Intent: ${f.intent}`,
      `Nodes: ${(f.nodes_executed || []).join(" -> ")}`,
    ];
    if (f.memory?.summarized_now) {
      parts.push(`Summarized >${f.memory.summary_threshold ?? 12} msgs`);
    }
    if (f.file_storage) parts.push(`Uploaded ${data.file_type?.toUpperCase()} to Cloudinary`);
    return parts.join(" • ");
  }
  if (url === "/api/threads" && method === "GET") {
    return `Loaded ${data?.total_threads ?? (data?.threads?.length || 0)} threads from MongoDB`;
  }
  if (url.startsWith("/api/threads/") && method === "GET") {
    const count = data?.messages?.length || 0;
    const mem = data?.memory;
    return mem
      ? `Loaded ${count} msgs • Window ${mem.active_window_count}/${mem.summary_threshold} • Summarized: ${mem.summarized_count}`
      : `Loaded ${count} messages from MongoDB`;
  }
  if (url.startsWith("/api/threads/") && method === "DELETE") {
    return "Deleted thread + messages (MongoDB) & checkpoints (SQLite)";
  }
  if (url === "/api/files/upload" && method === "POST") {
    const name = data?.file?.filename || "file";
    return data?.reused
      ? `${name} was already in your library`
      : `Uploaded ${name} • indexed ${data?.file?.rag_chunks || 0} chunks`;
  }
  if (url === "/api/files" && method === "GET") {
    return `Listed ${data?.total_files ?? (data?.files?.length || 0)} files from MongoDB`;
  }
  if (url.startsWith("/api/files/") && method === "DELETE") {
    return "Deleted asset (Cloudinary) & metadata (MongoDB)";
  }
  if (url.includes("/download")) return "Streamed file download from Cloudinary via Server";
  if (url.startsWith("/api/db/approvals/") && url.endsWith("/approve")) {
    return "Approved & executed MongoDB write via MCP HITL";
  }
  if (url.startsWith("/api/db/approvals/") && url.endsWith("/reject")) {
    return "Rejected pending MongoDB write via MCP HITL";
  }
  if (url.startsWith("/api/db/approvals")) {
    return `Loaded ${data?.count ?? (data?.approvals?.length || 0)} MongoDB HITL approvals`;
  }
  if (url.startsWith("/api/db/audit")) {
    return `Loaded ${data?.count ?? (data?.entries?.length || 0)} MongoDB HITL audit entries`;
  }
  if (url.startsWith("/api/settings/vault")) {
    if (method === "GET") return `Listed ${data?.count ?? 0} encrypted vault secrets`;
    if (method === "POST") return `Saved encrypted secret (${data?.secret?.key_name || "vault"})`;
    if (method === "DELETE") return "Deleted secret from vault";
  }
  if (url === "/api/settings/diagnostics") return "Loaded environment diagnostics";
  if (url.startsWith("/api/memories/settings")) return "Updated LTM auto-extract setting";
  if (url.startsWith("/api/memories")) {
    if (method === "GET") return `Loaded ${data?.count ?? (data?.memories?.length || 0)} long-term memories`;
    if (method === "POST" && url.endsWith("/export")) return `Exported ${data?.count ?? 0} memories`;
    if (method === "POST" && url.endsWith("/import")) return `Imported ${data?.imported ?? 0} memories`;
    if (method === "POST" && url.endsWith("/clear")) return `Cleared ${data?.deleted_count ?? 0} memories`;
    if (method === "POST") return "Saved long-term memory";
    if (method === "PATCH") return "Updated long-term memory";
    if (method === "DELETE") return "Deleted long-term memory";
  }
  if (url.startsWith("/api/auth/")) return `Auth: ${url.replace("/api/auth/", "")}`;
  if (url === "/api/AI/health") return "Gateway -> AI Service health check OK";
  return data?.message || "Completed";
}

if (import.meta.env.DEV) {
  api.interceptors.request.use((config) => {
    config.metadata = { startedAt: performance.now() };
    return config;
  });

  api.interceptors.response.use(
    (response) => {
      const startedAt = response.config?.metadata?.startedAt;
      const durationMs = startedAt ? Math.round(performance.now() - startedAt) : 0;
      const method = (response.config?.method || "GET").toUpperCase();
      const url = response.config?.url || "";
      const isBlob = response.config?.responseType === "blob";
      const data = isBlob ? null : response.data;

      emitFlowLog({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toLocaleTimeString(),
        method,
        url,
        status: response.status,
        durationMs,
        ok: true,
        summary: summarizeApiEvent(method, url, data),
        details: data?.debug_flow || (data?.memory ? { memory: data.memory } : null),
      });
      return response;
    },
    (error) => {
      const startedAt = error.config?.metadata?.startedAt;
      const durationMs = startedAt ? Math.round(performance.now() - startedAt) : 0;
      const method = (error.config?.method || "GET").toUpperCase();
      const url = error.config?.url || "";

      emitFlowLog({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toLocaleTimeString(),
        method,
        url,
        status: error.response?.status || "ERR",
        durationMs,
        ok: false,
        summary: getErrorMessage(error, "Request failed"),
        details: error.response?.data || null,
      });
      return Promise.reject(error);
    }
  );
}

export function getErrorMessage(err, fallback) {
  return (
    err?.response?.data?.message ||
    err?.response?.data?.detail ||
    err?.message ||
    fallback
  );
}

export async function checkHealth() {
  const { data } = await api.get("/api/AI/health");
  return data;
}

function parseSseFrame(frame) {
  let event = "message";
  const dataLines = [];
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  if (!dataLines.length) return null;
  try {
    return { event, data: JSON.parse(dataLines.join("\n")) };
  } catch {
    return null;
  }
}

const PLAN_SSE_EVENTS = new Set([
  "plan_created",
  "step_started",
  "step_completed",
  "step_failed",
  "step_waiting_hitl",
]);

export async function streamChatMessage(
  message,
  threadId,
  {
    onStatus,
    onToken,
    onPlanEvent,
    signal,
    dbProfileId = "local",
    dryRun = false,
    incognito = false,
    localOnly = false,
    llmProvider = "",
    resumePlan = false,
    approvalOutcome = "",
  } = {}
) {
  const startedAt = performance.now();
  const endpoint = resumePlan ? "/api/chat/plan/resume" : "/api/chat/stream";
  const bodyJson = JSON.stringify({
    message,
    thread_id: threadId,
    db_profile_id: dbProfileId || "local",
    dry_run: Boolean(dryRun),
    incognito: Boolean(incognito),
    local_only: Boolean(localOnly),
    llm_provider: llmProvider || "",
    resume_plan: Boolean(resumePlan),
    approval_outcome: approvalOutcome,
  });
  const doFetch = (token) => {
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    return fetch(`${SERVER_URL}${endpoint}`, {
      method: "POST",
      headers,
      credentials: "include",
      body: bodyJson,
      signal,
    });
  };
  let response = await doFetch(accessToken);
  if (response.status === 401) {
    const nextToken = await refreshAccessToken();
    if (nextToken) {
      response = await doFetch(nextToken);
    } else {
      authExpiredListener?.();
    }
  }

  if (!response.ok || !response.body) {
    let errMsg = `Request failed (${response.status})`;
    try {
      const errJson = await response.json();
      errMsg = errJson.message || errJson.detail || errMsg;
    } catch {
      // ignore non-JSON error body
    }
    if (import.meta.env.DEV) {
      emitFlowLog({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toLocaleTimeString(),
        method: "POST",
        url: endpoint,
        status: response.status,
        durationMs: Math.round(performance.now() - startedAt),
        ok: false,
        summary: errMsg,
        details: null,
      });
    }
    throw new Error(errMsg);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let donePayload = null;

  const processFrame = (frame) => {
    const parsed = parseSseFrame(frame);
    if (!parsed) return;
    if (parsed.event === "status") onStatus?.(parsed.data);
    else if (parsed.event === "token" && parsed.data?.text) onToken?.(parsed.data.text);
    else if (PLAN_SSE_EVENTS.has(parsed.event)) onPlanEvent?.(parsed.event, parsed.data);
    else if (parsed.event === "error") throw new Error(parsed.data?.message || "Stream error");
    else if (parsed.event === "done") donePayload = parsed.data;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) processFrame(frame);
    }
    if (buffer.trim()) processFrame(buffer);
  } catch (err) {
    if (err?.name === "AbortError") {
      try {
        await reader.cancel();
      } catch {
        // ignore cancel error
      }
      if (import.meta.env.DEV) {
        emitFlowLog({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: new Date().toLocaleTimeString(),
          method: "POST",
          url: endpoint,
          status: "ABORT",
          durationMs: Math.round(performance.now() - startedAt),
          ok: false,
          summary: "Stream stopped by user",
          details: null,
        });
      }
      return { aborted: true };
    }
    throw err;
  }

  if (import.meta.env.DEV && donePayload) {
    emitFlowLog({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toLocaleTimeString(),
      method: "POST",
      url: endpoint,
      status: 200,
      durationMs: Math.round(performance.now() - startedAt),
      ok: true,
      summary: summarizeApiEvent("POST", endpoint, donePayload),
      details: donePayload.debug_flow || null,
    });
  }

  return donePayload;
}

export async function fetchThreads() {
  const { data } = await api.get("/api/threads");
  return data.threads || [];
}

export async function fetchThreadHistory(threadId) {
  const { data } = await api.get(`/api/threads/${encodeURIComponent(threadId)}`);
  return data;
}

export async function renameThread(threadId, title) {
  const { data } = await api.patch(`/api/threads/${encodeURIComponent(threadId)}`, { title });
  return data.thread;
}

export async function deleteThread(threadId) {
  const { data } = await api.delete(`/api/threads/${encodeURIComponent(threadId)}`);
  return data;
}

export async function forkThread(threadId, messageId) {
  const { data } = await api.post(`/api/threads/${encodeURIComponent(threadId)}/fork`, {
    message_id: messageId,
  });
  return data;
}

export async function fetchGeneratedFiles() {
  const { data } = await api.get("/api/files");
  return data.files || [];
}

export async function uploadFileForRag(file, threadId, { onProgress } = {}) {
  const form = new FormData();
  form.append("file", file);
  form.append("thread_id", threadId);
  const { data } = await api.post("/api/files/upload", form, {
    timeout: 180000,
    onUploadProgress: (evt) => {
      if (!onProgress || !evt.total) return;
      onProgress(Math.min(99, Math.round((evt.loaded * 100) / evt.total)));
    },
  });
  return data;
}

export async function fetchFileChunks(fileId, limit = 200) {
  const { data } = await api.get(`/api/files/${encodeURIComponent(fileId)}/chunks`, {
    params: { limit },
  });
  return data;
}

export async function reindexFile(fileId) {
  const { data } = await api.post(`/api/files/${encodeURIComponent(fileId)}/reindex`);
  return data;
}

export async function deleteGeneratedFile(fileId) {
  const { data } = await api.delete(`/api/files/${encodeURIComponent(fileId)}`);
  return data;
}

export function getPreviewUrl(fileId) {
  return `${SERVER_URL}/api/files/${encodeURIComponent(fileId)}/preview`;
}

export async function fetchFileArrayBuffer(fileId) {
  const response = await api.get(`/api/files/${encodeURIComponent(fileId)}/preview`, {
    responseType: "arraybuffer",
  });
  return response.data;
}

export async function triggerFileDownload(fileId, filename = "download") {
  const response = await api.get(`/api/files/${encodeURIComponent(fileId)}/download`, {
    responseType: "blob",
  });
  const blobUrl = URL.createObjectURL(response.data);
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(blobUrl);
}

export async function fetchDbApprovals(statusOrParams = "all", limit = 100) {
  const params =
    typeof statusOrParams === "object" && statusOrParams !== null
      ? statusOrParams
      : { status: statusOrParams, limit };
  const { data } = await api.get("/api/db/approvals", { params });
  return data;
}

export async function bulkRejectDbWrites(approvalIds, note = "") {
  const { data } = await api.post("/api/db/approvals/bulk-reject", {
    approval_ids: approvalIds,
    note,
  });
  return data;
}

export async function fetchApprovalDiff(approvalId) {
  const { data } = await api.get(`/api/db/approvals/${encodeURIComponent(approvalId)}/diff`);
  return data;
}

export async function rollbackDbWrite(approvalId) {
  const { data } = await api.post(
    `/api/db/approvals/${encodeURIComponent(approvalId)}/rollback`,
    { confirm: true }
  );
  return data;
}

export async function downloadAuditReport(format = "csv", filters = {}) {
  const response = await api.get("/api/db/audit/export", {
    params: { format, limit: 200, ...filters },
    responseType: "blob",
  });
  const blobUrl = URL.createObjectURL(response.data);
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = `chatgun-audit-report.${format === "pdf" ? "pdf" : "csv"}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(blobUrl);
}

export async function fetchFirewallPolicies(mcpServer) {
  const { data } = await api.get("/api/db/policies", {
    params: mcpServer ? { mcp_server: mcpServer } : undefined,
  });
  return data.policies || [];
}

export async function saveFirewallPolicy(payload) {
  const { data } = await api.post("/api/db/policies", payload);
  return data.policy;
}

export async function deleteFirewallPolicy(policyId) {
  const { data } = await api.delete(`/api/db/policies/${encodeURIComponent(policyId)}`);
  return data;
}

export async function fetchDbAudit(limit = 25) {
  const { data } = await api.get("/api/db/audit", { params: { limit } });
  return data;
}

export async function approveDbWrite(approvalId, { confirmId = "", note = "" } = {}) {
  const { data } = await api.post(
    `/api/db/approvals/${encodeURIComponent(approvalId)}/approve`,
    { confirm: true, confirm_id: confirmId, note }
  );
  return data;
}

export async function rejectDbWrite(approvalId, note = "") {
  const { data } = await api.post(
    `/api/db/approvals/${encodeURIComponent(approvalId)}/reject`,
    { note }
  );
  return data;
}

export async function fetchAuthConfig() {
  const { data } = await api.get("/api/auth/config");
  return data;
}

export async function fetchCurrentUser() {
  const { data } = await api.get("/api/auth/me");
  return data;
}

export async function registerAccount({ name, email, password }) {
  const { data } = await api.post("/api/auth/register", { name, email, password });
  setAccessToken(data.access_token);
  return data;
}

export async function loginAccount({ email, password }) {
  const { data } = await api.post("/api/auth/login", { email, password });
  setAccessToken(data.access_token);
  return data;
}

export async function logoutAccount() {
  try {
    await api.post("/api/auth/logout");
  } finally {
    setAccessToken("");
  }
}

export async function fetchDiagnostics() {
  const { data } = await api.get("/api/settings/diagnostics");
  return data;
}

export async function fetchVaultSecrets() {
  const { data } = await api.get("/api/settings/vault");
  return data.secrets || [];
}

export async function saveVaultSecret({ key_name, label, category, value }) {
  const { data } = await api.post("/api/settings/vault", {
    key_name,
    label,
    category,
    value,
  });
  return data.secret;
}

export async function deleteVaultSecret(keyName) {
  const { data } = await api.delete(`/api/settings/vault/${encodeURIComponent(keyName)}`);
  return data;
}

export async function fetchDbProfiles() {
  const { data } = await api.get("/api/db/profiles");
  return data.profiles || [];
}

export async function createDbProfile(payload) {
  const { data } = await api.post("/api/db/profiles", payload);
  return data.profile;
}

export async function updateDbProfile(profileId, payload) {
  const { data } = await api.patch(`/api/db/profiles/${encodeURIComponent(profileId)}`, payload);
  return data.profile;
}

export async function deleteDbProfile(profileId) {
  const { data } = await api.delete(`/api/db/profiles/${encodeURIComponent(profileId)}`);
  return data;
}

export async function testDbProfile(profileId) {
  const { data } = await api.post(`/api/db/profiles/${encodeURIComponent(profileId)}/test`);
  return data;
}

export async function unlockDbProfile(profileId, payload) {
  const { data } = await api.post(
    `/api/db/profiles/${encodeURIComponent(profileId)}/unlock`,
    payload
  );
  return data.profile;
}

export async function lockDbProfile(profileId) {
  const { data } = await api.post(`/api/db/profiles/${encodeURIComponent(profileId)}/lock`);
  return data.profile;
}

export async function setThreadDbProfile(threadId, dbProfileId) {
  const { data } = await api.patch(
    `/api/threads/${encodeURIComponent(threadId)}/db-profile`,
    { db_profile_id: dbProfileId }
  );
  return data.thread;
}

export async function setThreadIncognito(threadId, incognito) {
  const { data } = await api.patch(
    `/api/threads/${encodeURIComponent(threadId)}/incognito`,
    { incognito: Boolean(incognito) }
  );
  return data.thread;
}

export async function fetchMemories(params = {}) {
  const { data } = await api.get("/api/memories", { params });
  return data.memories || [];
}

export async function createMemory(payload) {
  const { data } = await api.post("/api/memories", payload);
  return data.memory;
}

export async function updateMemory(memoryId, patch) {
  const { data } = await api.patch(`/api/memories/${encodeURIComponent(memoryId)}`, patch);
  return data.memory;
}

export async function deleteMemory(memoryId) {
  const { data } = await api.delete(`/api/memories/${encodeURIComponent(memoryId)}`);
  return data;
}

export async function exportMemories() {
  const { data } = await api.post("/api/memories/export");
  return data;
}

export async function importMemories(memories) {
  const { data } = await api.post("/api/memories/import", { memories });
  return data;
}

export async function clearMemories(scope = "all") {
  const { data } = await api.post("/api/memories/clear", { scope });
  return data;
}

export async function fetchMemorySettings() {
  const { data } = await api.get("/api/memories/settings");
  return data.settings || { auto_extract: true };
}

export async function updateMemorySettings(payload) {
  const { data } = await api.patch("/api/memories/settings", payload);
  return data.settings || { auto_extract: true };
}

export async function fetchDashboardWidgets() {
  const { data } = await api.get("/api/dashboards");
  return data.widgets || [];
}

export async function pinDashboardWidget(payload) {
  const { data } = await api.post("/api/dashboards", payload);
  return data.widget;
}

export async function refreshDashboardWidget(widgetId) {
  const { data } = await api.post(`/api/dashboards/${encodeURIComponent(widgetId)}/refresh`);
  return data.widget;
}

export async function deleteDashboardWidget(widgetId) {
  const { data } = await api.delete(`/api/dashboards/${encodeURIComponent(widgetId)}`);
  return data;
}

export async function fetchTraces(limit = 30) {
  const { data } = await api.get("/api/traces", { params: { limit } });
  return data.traces || [];
}

export async function fetchTraceRollup() {
  const { data } = await api.get("/api/traces/rollup");
  return data.months || [];
}

export async function fetchMcpServers() {
  const { data } = await api.get("/api/mcp/servers");
  return data.servers || [];
}

export async function createMcpServer(payload) {
  const { data } = await api.post("/api/mcp/servers", payload);
  return data.server;
}

export async function updateMcpServer(serverId, patch) {
  const { data } = await api.patch(`/api/mcp/servers/${encodeURIComponent(serverId)}`, patch);
  return data.server;
}

export async function deleteMcpServer(serverId) {
  const { data } = await api.delete(`/api/mcp/servers/${encodeURIComponent(serverId)}`);
  return data;
}

export async function pingMcpServer(serverId) {
  const { data } = await api.post(`/api/mcp/servers/${encodeURIComponent(serverId)}/ping`);
  return data;
}

export async function restartMcpServer(serverId) {
  const { data } = await api.post(`/api/mcp/servers/${encodeURIComponent(serverId)}/restart`);
  return data;
}

export async function fetchMcpServerTools(serverId) {
  const { data } = await api.get(`/api/mcp/servers/${encodeURIComponent(serverId)}/tools`);
  return data.tools || [];
}

export async function fetchMcpServerAudit(serverId, limit = 20) {
  const { data } = await api.get(`/api/mcp/servers/${encodeURIComponent(serverId)}/audit`, {
    params: { limit },
  });
  return data.entries || [];
}

export async function fetchPlaybooks() {
  const { data } = await api.get("/api/playbooks");
  return data.playbooks || [];
}

export async function createPlaybook(payload) {
  const { data } = await api.post("/api/playbooks", payload);
  return data.playbook;
}

export async function updatePlaybook(playbookId, patch) {
  const { data } = await api.patch(`/api/playbooks/${encodeURIComponent(playbookId)}`, patch);
  return data.playbook;
}

export async function deletePlaybook(playbookId) {
  const { data } = await api.delete(`/api/playbooks/${encodeURIComponent(playbookId)}`);
  return data;
}

export async function startPlaybookRun(playbookId, payload) {
  const { data } = await api.post(`/api/playbooks/${encodeURIComponent(playbookId)}/runs`, payload);
  return data;
}

export async function updatePlaybookRun(playbookId, runId, patch) {
  const { data } = await api.patch(
    `/api/playbooks/${encodeURIComponent(playbookId)}/runs/${encodeURIComponent(runId)}`,
    patch
  );
  return data.playbook;
}

export async function fetchSchedules() {
  const { data } = await api.get("/api/schedules");
  return data.schedules || [];
}

export async function createSchedule(payload) {
  const { data } = await api.post("/api/schedules", payload);
  return data.schedule;
}

export async function updateSchedule(scheduleId, patch) {
  const { data } = await api.patch(`/api/schedules/${encodeURIComponent(scheduleId)}`, patch);
  return data.schedule;
}

export async function deleteSchedule(scheduleId) {
  const { data } = await api.delete(`/api/schedules/${encodeURIComponent(scheduleId)}`);
  return data;
}

export async function runScheduleNow(scheduleId) {
  const { data } = await api.post(`/api/schedules/${encodeURIComponent(scheduleId)}/run`);
  return data.schedule;
}

export async function fetchLlmStatus() {
  const { data } = await api.get("/api/settings/llm");
  return data;
}

export async function setThreadPrivacy(threadId, payload) {
  const { data } = await api.patch(`/api/threads/${encodeURIComponent(threadId)}/privacy`, payload);
  return data.thread;
}

export default api;
