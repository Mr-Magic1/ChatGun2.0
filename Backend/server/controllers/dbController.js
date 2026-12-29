import ai from "../services/aiService.js";
import * as profiles from "../services/dbProfileService.js";
import { HttpError } from "../utils/httpError.js";

function rethrowUpstream(err) {
  const status = err.response?.status || 502;
  const detail = err.response?.data?.detail || err.message || "Database MCP request failed";
  throw new HttpError(status, detail);
}

export async function listApprovals(req, res) {
  try {
    const params = {
      status: String(req.query.status || "pending"),
      limit: Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50)),
      user_id: req.userId,
      is_admin: req.userRole === "admin",
    };
    if (req.query.risk) params.risk = String(req.query.risk);
    if (req.query.mcp_server) params.mcp_server = String(req.query.mcp_server);
    if (req.query.profile_id) params.profile_id = String(req.query.profile_id);
    if (req.query.thread_id) params.thread_id = String(req.query.thread_id);
    const { data } = await ai.get("/db/approvals", { params });
    res.json({ success: true, ...data });
  } catch (err) {
    rethrowUpstream(err);
  }
}

export async function getAuditLog(req, res) {
  try {
    const params = {
      limit: Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 25)),
      user_id: req.userId,
      is_admin: req.userRole === "admin",
    };
    if (req.query.mcp_server) params.mcp_server = String(req.query.mcp_server);
    if (req.query.profile_id) params.profile_id = String(req.query.profile_id);
    const { data } = await ai.get("/db/audit", { params });
    res.json({ success: true, ...data });
  } catch (err) {
    rethrowUpstream(err);
  }
}

export async function exportAudit(req, res) {
  try {
    const format = req.query.format === "pdf" ? "pdf" : "csv";
    const params = {
      format,
      limit: Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 100)),
      user_id: req.userId,
      is_admin: req.userRole === "admin",
    };
    if (req.query.mcp_server) params.mcp_server = String(req.query.mcp_server);
    if (req.query.profile_id) params.profile_id = String(req.query.profile_id);
    const upstream = await ai.get("/db/audit/export", { params, responseType: "stream" });
    res.set({
      "Content-Type": format === "pdf" ? "application/pdf" : "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="chatgun-audit-report.${format}"`,
      "X-Content-Type-Options": "nosniff",
    });
    upstream.data.on("error", () => res.destroy());
    upstream.data.pipe(res);
  } catch (err) {
    rethrowUpstream(err);
  }
}

export async function bulkRejectWrites(req, res) {
  try {
    const { data } = await ai.post("/db/approvals/bulk-reject", {
      approval_ids: Array.isArray(req.body?.approval_ids) ? req.body.approval_ids : [],
      user_id: req.userId,
      is_admin: req.userRole === "admin",
      note: String(req.body?.note || ""),
    });
    res.json({ success: true, ...data });
  } catch (err) {
    rethrowUpstream(err);
  }
}

export async function getApprovalDiff(req, res) {
  try {
    const id = encodeURIComponent(req.params.approvalId);
    const { data } = await ai.get(`/db/approvals/${id}/diff`, {
      params: { user_id: req.userId, is_admin: req.userRole === "admin" },
    });
    res.json({ success: true, ...data });
  } catch (err) {
    rethrowUpstream(err);
  }
}

export async function rollbackWrite(req, res) {
  try {
    const id = encodeURIComponent(req.params.approvalId);
    const { data } = await ai.post(`/db/approvals/${id}/rollback`, {
      confirm: Boolean(req.body?.confirm),
      user_id: req.userId,
      is_admin: req.userRole === "admin",
    });
    res.json({ success: true, ...data });
  } catch (err) {
    rethrowUpstream(err);
  }
}

export async function listPolicies(req, res) {
  try {
    const params = req.query.mcp_server ? { mcp_server: String(req.query.mcp_server) } : {};
    const { data } = await ai.get("/db/policies", { params });
    res.json({ success: true, ...data });
  } catch (err) {
    rethrowUpstream(err);
  }
}

export async function upsertPolicy(req, res) {
  try {
    const { data } = await ai.post("/db/policies", {
      mcp_server: String(req.body?.mcp_server || ""),
      tool_name: String(req.body?.tool_name || "*"),
      profile_id: String(req.body?.profile_id || "*"),
      mode: String(req.body?.mode || ""),
      user_id: req.userId,
      is_admin: req.userRole === "admin",
    });
    res.json({ success: true, ...data });
  } catch (err) {
    rethrowUpstream(err);
  }
}

export async function removePolicy(req, res) {
  try {
    const { data } = await ai.delete(`/db/policies/${encodeURIComponent(req.params.policyId)}`, {
      params: { is_admin: req.userRole === "admin" },
    });
    res.json({ success: true, ...data });
  } catch (err) {
    rethrowUpstream(err);
  }
}

export async function approveWrite(req, res) {
  try {
    const id = encodeURIComponent(req.params.approvalId);
    const { data } = await ai.post(`/db/approvals/${id}/approve`, {
      confirm: Boolean(req.body?.confirm),
      confirm_id: String(req.body?.confirm_id || ""),
      user_id: req.userId,
      is_admin: req.userRole === "admin",
      note: String(req.body?.note || ""),
    });
    res.json({ success: true, ...data });
  } catch (err) {
    rethrowUpstream(err);
  }
}

export async function retryWrite(req, res) {
  try {
    const id = encodeURIComponent(req.params.approvalId);
    const { data } = await ai.post(`/db/approvals/${id}/retry`, {
      confirm: Boolean(req.body?.confirm),
      confirm_id: String(req.body?.confirm_id || ""),
      user_id: req.userId,
      is_admin: req.userRole === "admin",
    });
    res.json({ success: true, ...data });
  } catch (err) {
    rethrowUpstream(err);
  }
}

export async function rejectWrite(req, res) {
  try {
    const id = encodeURIComponent(req.params.approvalId);
    const { data } = await ai.post(`/db/approvals/${id}/reject`, {
      user_id: req.userId,
      is_admin: req.userRole === "admin",
      note: String(req.body?.note || ""),
    });
    res.json({ success: true, ...data });
  } catch (err) {
    rethrowUpstream(err);
  }
}

export async function listProfiles(req, res) {
  const list = await profiles.listProfiles(req.userId);
  res.json({ success: true, count: list.length, profiles: list });
}

export async function createProfile(req, res) {
  const profile = await profiles.createProfile(req.userId, req.body);
  res.status(201).json({ success: true, profile });
}

export async function updateProfile(req, res) {
  const profile = await profiles.updateProfile(req.userId, req.params.profileId, req.body);
  res.json({ success: true, profile });
}

export async function deleteProfile(req, res) {
  const result = await profiles.deleteProfile(req.userId, req.params.profileId);
  res.json({ success: true, ...result });
}

export async function testProfile(req, res) {
  try {
    const result = await profiles.testProfileConnection(req.userId, req.params.profileId);
    res.json({ success: true, ...result });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    rethrowUpstream(err);
  }
}

export async function unlockProfile(req, res) {
  const profile = await profiles.unlockProfileWrites(req.userId, req.params.profileId, {
    confirm: Boolean(req.body?.confirm),
    password: req.body?.password,
    confirmText: req.body?.confirm_text,
    minutes: req.body?.minutes,
  });
  res.json({ success: true, profile });
}

export async function lockProfile(req, res) {
  const profile = await profiles.lockProfileWrites(req.userId, req.params.profileId);
  res.json({ success: true, profile });
}
