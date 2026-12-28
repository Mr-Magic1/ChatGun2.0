import ai from "../services/aiService.js";
import { HttpError } from "../utils/httpError.js";

function rethrowUpstream(err) {
  const status = err.response?.status || 502;
  const detail = err.response?.data?.detail || err.message || "Database MCP request failed";
  throw new HttpError(status, detail);
}

export async function listApprovals(req, res) {
  try {
    const status = String(req.query.status || "pending");
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const { data } = await ai.get("/db/approvals", { params: { status, limit } });
    res.json({ success: true, ...data });
  } catch (err) {
    rethrowUpstream(err);
  }
}

export async function getAuditLog(req, res) {
  try {
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
    const { data } = await ai.get("/db/audit", { params: { limit } });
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
      note: String(req.body?.note || ""),
    });
    res.json({ success: true, ...data });
  } catch (err) {
    rethrowUpstream(err);
  }
}
