import crypto from "crypto";
import Memory from "../models/memorySchema.js";
import User from "../models/userSchema.js";
import { escapeRegex } from "../utils/helpers.js";
import { HttpError } from "../utils/httpError.js";
import ai from "./aiService.js";

const VALID_TYPES = new Set(["semantic", "glossary", "episodic", "procedural"]);
const VALID_SENSITIVITY = new Set(["standard", "local_only"]);

const SECRET_PATTERNS = [
  /mongodb(?:\+srv)?:\/\/[^/\s]+:[^@\s]+@/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\b(?:password|passwd|api[_-]?key|secret|private[_-]?key)\s*[:=]\s*['"]?[^\s'"]{6,}/i,
];

function containsSecret(text) {
  return SECRET_PATTERNS.some((re) => re.test(String(text || "")));
}

function normalizeScope(scope) {
  const clean = String(scope || "global").trim() || "global";
  if (
    clean === "global" ||
    clean.startsWith("db_profile:") ||
    clean.startsWith("thread:")
  ) {
    return clean;
  }
  return "global";
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.map((t) => String(t).trim().toLowerCase().slice(0, 32)).filter(Boolean))].slice(0, 10);
}

export function formatMemory(doc) {
  return {
    memory_id: doc.memoryId,
    type: doc.type,
    content: doc.content,
    tags: doc.tags || [],
    scope: doc.scope || "global",
    sensitivity: doc.sensitivity || "standard",
    confidence: doc.confidence ?? 0.8,
    pinned: Boolean(doc.pinned),
    usage_count: doc.usageCount || 0,
    last_used_at: doc.lastUsedAt || null,
    source_thread_id: doc.sourceThreadId || null,
    source_message_id: doc.sourceMessageId || null,
    superseded_by: doc.supersededBy || null,
    expires_at: doc.expiresAt || null,
    created_at: doc.createdAt,
    updated_at: doc.updatedAt,
  };
}

async function syncVectorUpsert(doc) {
  try {
    await ai.post("/ltm/vectors/upsert", {
      user_id: doc.userId,
      memory_id: doc.memoryId,
      content: doc.content,
      type: doc.type,
      scope: doc.scope,
      sensitivity: doc.sensitivity,
      pinned: doc.pinned,
      confidence: doc.confidence,
      updated_at: doc.updatedAt?.toISOString?.() || new Date().toISOString(),
    });
  } catch (err) {
    console.warn("LTM vector upsert skipped:", err.message);
  }
}

async function syncVectorDelete(userId, memoryId) {
  try {
    await ai.delete(`/ltm/vectors/${encodeURIComponent(memoryId)}`, {
      params: { user_id: userId },
    });
  } catch (err) {
    console.warn("LTM vector delete skipped:", err.message);
  }
}

export async function listMemories(userId, query = {}) {
  const filter = { userId };
  const includeSuperseded = query.include_superseded === true || query.include_superseded === "true";
  if (!includeSuperseded) filter.supersededBy = null;
  if (query.type && VALID_TYPES.has(query.type)) filter.type = query.type;
  if (query.scope && query.scope !== "all") filter.scope = String(query.scope);
  if (query.sensitivity && VALID_SENSITIVITY.has(query.sensitivity)) {
    filter.sensitivity = query.sensitivity;
  }
  if (query.pinned === "true" || query.pinned === true) filter.pinned = true;
  if (query.search && String(query.search).trim()) {
    const rx = new RegExp(escapeRegex(query.search), "i");
    filter.$or = [{ content: rx }, { tags: rx }];
  }

  const limit = Math.min(200, Math.max(1, Number.parseInt(query.limit, 10) || 100));
  const docs = await Memory.find(filter).sort({ pinned: -1, updatedAt: -1 }).limit(limit);
  return docs.map(formatMemory);
}

export async function createMemory(userId, input) {
  const content = String(input?.content || "").trim();
  if (content.length < 3 || content.length > 2000) {
    throw new HttpError(400, "Memory content must be between 3 and 2000 characters.");
  }
  if (containsSecret(content)) {
    throw new HttpError(400, "Refused to store potential secret, token, or URI in Long-Term Memory.");
  }
  const type = VALID_TYPES.has(input?.type) ? input.type : "semantic";
  const sensitivity = VALID_SENSITIVITY.has(input?.sensitivity) ? input.sensitivity : "standard";
  const confidence = Math.min(1, Math.max(0, Number(input?.confidence ?? 0.8)));

  let expiresAt = null;
  if (input?.expires_at) {
    const d = new Date(input.expires_at);
    if (Number.isNaN(d.getTime())) throw new HttpError(400, "Invalid expires_at date.");
    expiresAt = d;
  }

  const doc = await Memory.create({
    memoryId: crypto.randomUUID().replace(/-/g, ""),
    userId,
    type,
    content,
    tags: normalizeTags(input?.tags),
    scope: normalizeScope(input?.scope),
    sensitivity,
    confidence: Number.isFinite(confidence) ? confidence : 0.8,
    pinned: Boolean(input?.pinned),
    sourceThreadId: input?.source_thread_id || null,
    sourceMessageId: input?.source_message_id || null,
    expiresAt,
  });

  await syncVectorUpsert(doc);
  return formatMemory(doc);
}

export async function updateMemory(userId, memoryId, patch) {
  const doc = await Memory.findOne({ userId, memoryId });
  if (!doc) throw new HttpError(404, "Memory not found.");

  if (patch?.content != null) {
    const clean = String(patch.content).trim();
    if (clean.length < 3 || clean.length > 2000) {
      throw new HttpError(400, "Memory content must be between 3 and 2000 characters.");
    }
    if (containsSecret(clean)) {
      throw new HttpError(400, "Refused to store potential secret, token, or URI in Long-Term Memory.");
    }
    doc.content = clean;
  }
  if (patch?.type && VALID_TYPES.has(patch.type)) doc.type = patch.type;
  if (patch?.scope != null) doc.scope = normalizeScope(patch.scope);
  if (patch?.sensitivity && VALID_SENSITIVITY.has(patch.sensitivity)) {
    doc.sensitivity = patch.sensitivity;
  }
  if (patch?.tags != null) doc.tags = normalizeTags(patch.tags);
  if (patch?.pinned != null) doc.pinned = Boolean(patch.pinned);
  if (patch?.confidence != null) {
    const c = Number(patch.confidence);
    if (Number.isFinite(c)) doc.confidence = Math.min(1, Math.max(0, c));
  }
  if (patch?.expires_at !== undefined) {
    if (!patch.expires_at) {
      doc.expiresAt = null;
    } else {
      const d = new Date(patch.expires_at);
      if (Number.isNaN(d.getTime())) throw new HttpError(400, "Invalid expires_at date.");
      doc.expiresAt = d;
    }
  }

  await doc.save();
  await syncVectorUpsert(doc);
  return formatMemory(doc);
}

export async function deleteMemory(userId, memoryId) {
  const doc = await Memory.findOneAndDelete({ userId, memoryId });
  if (!doc) throw new HttpError(404, "Memory not found.");
  await syncVectorDelete(userId, memoryId);
  return { deleted: true, memory_id: memoryId };
}

export async function exportMemories(userId) {
  const docs = await Memory.find({ userId, supersededBy: null }).sort({ pinned: -1, createdAt: 1 });
  return {
    version: 1,
    exported_at: new Date().toISOString(),
    count: docs.length,
    memories: docs.map(formatMemory),
  };
}

export async function importMemories(userId, items) {
  if (!Array.isArray(items) || !items.length) {
    throw new HttpError(400, "memories must be a non-empty array.");
  }
  const existing = await Memory.find({ userId, supersededBy: null }).select("content scope type");
  const seen = new Set(existing.map((m) => `${m.scope}|${m.type}|${m.content.toLowerCase()}`));

  let imported = 0;
  let skipped = 0;
  let rejectedSecrets = 0;

  for (const item of items.slice(0, 200)) {
    const content = String(item?.content || "").trim();
    if (content.length < 3) {
      skipped += 1;
      continue;
    }
    if (containsSecret(content)) {
      rejectedSecrets += 1;
      continue;
    }
    const scope = normalizeScope(item?.scope);
    const type = VALID_TYPES.has(item?.type) ? item.type : "semantic";
    const key = `${scope}|${type}|${content.toLowerCase()}`;
    if (seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    await createMemory(userId, { ...item, content, scope, type });
    imported += 1;
  }
  return { imported, skipped, rejected_secrets: rejectedSecrets };
}

export async function clearMemories(userId, { scope } = {}) {
  const filter = { userId };
  if (scope && scope !== "all") filter.scope = String(scope);
  const res = await Memory.deleteMany(filter);
  try {
    await ai.post("/ltm/vectors/clear", {
      user_id: userId,
      scope: scope && scope !== "all" ? String(scope) : null,
    });
  } catch (err) {
    console.warn("LTM vector clear skipped:", err.message);
  }
  return { cleared: true, deleted_count: res.deletedCount };
}

const STOP_WORDS = new Set([
  "my", "the", "a", "an", "of", "for", "about", "that", "this",
  "me", "i", "to", "is", "in", "on", "with", "all", "and", "or",
]);

function activeNotExpiredFilter(userId) {
  return {
    userId,
    supersededBy: null,
    $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
  };
}

export async function getPinnedForContext(
  userId,
  dbProfileId = "local",
  threadId = null,
  { includeLocalOnly = false } = {}
) {
  const scopes = ["global"];
  if (dbProfileId) scopes.push(`db_profile:${dbProfileId}`);
  if (threadId) scopes.push(`thread:${threadId}`);
  const filter = {
    ...activeNotExpiredFilter(userId),
    pinned: true,
    scope: { $in: scopes },
  };
  if (!includeLocalOnly) filter.sensitivity = "standard";

  const docs = await Memory.find(filter).sort({ updatedAt: -1 }).limit(12);
  return docs.map((d) => ({
    memory_id: d.memoryId,
    type: d.type,
    content: d.content,
    scope: d.scope,
    sensitivity: d.sensitivity,
    pinned: true,
    confidence: d.confidence ?? 0.9,
    updated_ts: d.updatedAt ? d.updatedAt.getTime() / 1000 : Date.now() / 1000,
  }));
}

export async function saveExplicitMemory(userId, input) {
  const content = String(input?.content || "").trim();
  if (content.length < 3 || content.length > 2000) {
    throw new HttpError(400, "Memory content must be between 3 and 2000 characters.");
  }
  if (containsSecret(content)) {
    throw new HttpError(400, "Refused to store potential secret, token, or URI in Long-Term Memory.");
  }
  const scope = normalizeScope(input?.scope);
  const type = VALID_TYPES.has(input?.type) ? input.type : "semantic";
  const existing = await Memory.findOne({
    ...activeNotExpiredFilter(userId),
    scope,
    type,
    content: new RegExp(`^${escapeRegex(content)}$`, "i"),
  });
  if (existing) {
    if (!existing.pinned) {
      existing.pinned = true;
      existing.confidence = Math.max(existing.confidence ?? 0.8, 1.0);
      await existing.save();
      await syncVectorUpsert(existing);
    }
    return { memory: formatMemory(existing), duplicate: true };
  }
  const created = await createMemory(userId, {
    content,
    type,
    scope,
    tags: input?.tags || [],
    sensitivity: VALID_SENSITIVITY.has(input?.sensitivity) ? input.sensitivity : "standard",
    confidence: 1.0,
    pinned: true,
    source_thread_id: input?.source_thread_id || null,
    source_message_id: input?.source_message_id || null,
  });
  return { memory: created, duplicate: false };
}

export async function findMemoriesForForget(userId, query, limit = 8) {
  const raw = String(query || "").trim().toLowerCase();
  if (!raw) return [];
  const tokens = raw
    .split(/[^a-z0-9_:-]+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  const docs = await Memory.find(activeNotExpiredFilter(userId))
    .sort({ pinned: -1, updatedAt: -1 })
    .limit(200);

  const scored = [];
  for (const doc of docs) {
    const contentLower = doc.content.toLowerCase();
    const tagsLower = (doc.tags || []).map((t) => t.toLowerCase());
    let score = 0;
    if (contentLower.includes(raw)) score += 5;
    for (const tok of tokens) {
      const stem = tok.length >= 5 ? tok.slice(0, 5) : tok;
      if (contentLower.includes(tok)) score += 1.5;
      else if (contentLower.includes(stem)) score += 1;
      if (tagsLower.some((t) => t.includes(tok) || t.includes(stem))) score += 2;
    }
    if (score > 0) scored.push({ doc, score });
  }
  scored.sort((a, b) => b.score - a.score || (b.doc.pinned ? 1 : 0) - (a.doc.pinned ? 1 : 0));
  return scored.slice(0, limit).map(({ doc }) => formatMemory(doc));
}

export function formatForgetResponse(query, matches) {
  if (!matches.length) {
    return `I found no saved Long-Term Memories matching **${query}**. Nothing was deleted.`;
  }
  const lines = [
    `I found **${matches.length}** saved memor${matches.length === 1 ? "y" : "ies"} matching **${query}**. Nothing has been deleted yet — confirm which one(s) to delete:`,
    "",
  ];
  for (const m of matches) {
    const badgeBits = [m.type, m.scope];
    if (m.sensitivity === "local_only") badgeBits.push("local_only");
    if (m.pinned) badgeBits.push("pinned");
    lines.push(`- \`${m.memory_id}\` (**${badgeBits.join(" · ")}**): ${m.content}`);
  }
  lines.push(
    "",
    "To delete one, confirm in the **Memory Manager** or call `DELETE /api/memories/<memory_id>`."
  );
  return lines.join("\n");
}

export async function recordMemoryUsage(userId, memoryIds) {
  const unique = [...new Set((memoryIds || []).filter(Boolean))];
  if (!unique.length) return;
  await Memory.updateMany(
    { userId, memoryId: { $in: unique } },
    { $inc: { usageCount: 1 }, $set: { lastUsedAt: new Date() } }
  );
}

export async function runBackgroundExtraction({
  userId,
  threadId,
  dbProfileId = "local",
  userMessage,
  assistantMessage,
  previousAssistantMessage = "",
  intent = "chat",
  userMessageId = null,
}) {
  if (!userMessage || String(userMessage).trim().length < 8) {
    return { saved: 0, merged: 0, superseded: 0, skipped: 0, rejected_secrets: 0 };
  }
  const { data } = await ai.post("/ltm/extract", {
    user_id: userId,
    user_message: userMessage,
    assistant_message: assistantMessage || "",
    db_profile_id: dbProfileId || "local",
    previous_assistant_message: previousAssistantMessage || "",
    intent: intent || "chat",
  });

  const stats = {
    saved: 0,
    merged: 0,
    superseded: 0,
    skipped: 0,
    rejected_secrets: Number(data?.rejected_secrets || 0),
  };

  for (const item of data?.items || []) {
    const cand = item?.candidate;
    const res = item?.resolution || { action: "add_new" };
    const text = String(res.content || cand?.content || "").trim();
    if (!cand || text.length < 4) continue;
    if (containsSecret(text)) {
      stats.rejected_secrets += 1;
      continue;
    }

    if (res.action === "skip_duplicate") {
      stats.skipped += 1;
      continue;
    }

    if (res.action === "merge" && res.target_memory_id) {
      const target = await Memory.findOne({ userId, memoryId: res.target_memory_id, supersededBy: null });
      if (target) {
        target.content = text;
        target.confidence = Math.max(target.confidence ?? 0.75, Number(cand.confidence ?? 0.75));
        if (Array.isArray(cand.tags) && cand.tags.length) {
          target.tags = normalizeTags([...(target.tags || []), ...cand.tags]);
        }
        await target.save();
        await syncVectorUpsert(target);
        stats.merged += 1;
        continue;
      }
    }

    const created = await createMemory(userId, {
      content: text,
      type: cand.type,
      scope: cand.scope,
      tags: cand.tags,
      sensitivity: cand.sensitivity,
      confidence: cand.confidence,
      pinned: false,
      source_thread_id: threadId,
      source_message_id: userMessageId,
    });

    if (res.action === "supersede" && res.target_memory_id) {
      await Memory.updateOne(
        { userId, memoryId: res.target_memory_id, supersededBy: null },
        { $set: { supersededBy: created.memory_id } }
      );
      await syncVectorDelete(userId, res.target_memory_id);
      stats.superseded += 1;
    } else {
      stats.saved += 1;
    }
  }
  return stats;
}

export async function getMemorySettings(userId) {
  const user = await User.findOne({ userId }).select("ltmAutoExtract").lean();
  return {
    auto_extract: user?.ltmAutoExtract !== false,
  };
}

export async function updateMemorySettings(userId, patch = {}) {
  const autoExtract =
    typeof patch.auto_extract === "boolean" ? patch.auto_extract : true;
  await User.findOneAndUpdate(
    { userId },
    { $set: { ltmAutoExtract: autoExtract }, $setOnInsert: { userId } },
    { upsert: true, returnDocument: "after" }
  );
  return { auto_extract: autoExtract };
}
