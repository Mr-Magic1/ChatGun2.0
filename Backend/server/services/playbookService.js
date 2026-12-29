import crypto from "crypto";
import Playbook from "../models/playbookSchema.js";
import { HttpError } from "../utils/httpError.js";

const VAR_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;
const MAX_RUN_HISTORY = 25;
const ALLOWED_INPUT_TYPES = new Set(["text", "number", "date", "select"]);
const ALLOWED_RUN_STATUSES = new Set(["running", "completed", "paused", "failed"]);

export function extractVariables(template = "") {
  const seen = new Set();
  const out = [];
  for (const m of String(template).matchAll(VAR_RE)) {
    const name = m[1];
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

function toLabel(name) {
  return name
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function normalizeInputSchema(promptTemplate, rawSchema) {
  const vars = extractVariables(promptTemplate);
  const byName = new Map();
  if (Array.isArray(rawSchema)) {
    for (const item of rawSchema) {
      const name = String(item?.name || "").trim();
      if (!name || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) continue;
      byName.set(name, {
        name,
        label: String(item.label || toLabel(name)).trim().slice(0, 80),
        type: ALLOWED_INPUT_TYPES.has(item.type) ? item.type : "text",
        defaultValue: String(item.default_value ?? item.defaultValue ?? "").slice(0, 300),
        placeholder: String(item.placeholder || "").slice(0, 120),
        required: item.required !== false,
        options: Array.isArray(item.options)
          ? item.options.map((o) => String(o).trim()).filter(Boolean).slice(0, 20)
          : [],
      });
    }
  }
  // Ensure every {{var}} in promptTemplate has an inputSchema entry
  return vars.map((name) => {
    if (byName.has(name)) return byName.get(name);
    const inferredType = /date/i.test(name) && !/range/i.test(name) ? "date" : /count|limit|days|num/i.test(name) ? "number" : "text";
    return {
      name,
      label: toLabel(name),
      type: inferredType,
      defaultValue: "",
      placeholder: `Enter ${toLabel(name).toLowerCase()}`,
      required: true,
      options: [],
    };
  });
}

function normalizeMcps(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((s) => String(s || "").trim().toLowerCase()).filter(Boolean))].slice(0, 12);
}

export function formatPlaybook(doc) {
  return {
    playbook_id: doc.playbookId,
    title: doc.title,
    description: doc.description || "",
    prompt_template: doc.promptTemplate,
    input_schema: (doc.inputSchema || []).map((f) => ({
      name: f.name,
      label: f.label,
      type: f.type,
      default_value: f.defaultValue || "",
      placeholder: f.placeholder || "",
      required: f.required !== false,
      options: f.options || [],
    })),
    required_mcps: doc.requiredMcps || [],
    default_db_profile_id: doc.defaultDbProfileId || "local",
    pinned: Boolean(doc.pinned),
    source_thread_id: doc.sourceThreadId || null,
    source_message_id: doc.sourceMessageId || null,
    run_history: (doc.runHistory || []).map((r) => ({
      run_id: r.runId,
      thread_id: r.threadId,
      variables: r.variables || {},
      rendered_prompt: r.renderedPrompt || "",
      status: r.status,
      summary: r.summary || "",
      started_at: r.startedAt,
      finished_at: r.finishedAt || null,
    })),
    created_at: doc.createdAt,
    updated_at: doc.updatedAt,
  };
}

export async function listPlaybooks(userId) {
  const docs = await Playbook.find({ userId })
    .sort({ pinned: -1, updatedAt: -1 })
    .limit(100);
  return docs.map(formatPlaybook);
}

export async function getPlaybook(userId, playbookId) {
  const doc = await Playbook.findOne({ userId, playbookId });
  if (!doc) throw new HttpError(404, "Playbook not found.");
  return doc;
}

export async function createPlaybook(userId, input = {}) {
  const title = String(input.title || "").trim().slice(0, 120);
  const promptTemplate = String(input.prompt_template || "").trim().slice(0, 8000);
  if (!title) throw new HttpError(400, "title is required.");
  if (!promptTemplate) throw new HttpError(400, "prompt_template is required.");

  const doc = await Playbook.create({
    playbookId: crypto.randomUUID().replace(/-/g, ""),
    userId,
    title,
    description: String(input.description || "").trim().slice(0, 400),
    promptTemplate,
    inputSchema: normalizeInputSchema(promptTemplate, input.input_schema),
    requiredMcps: normalizeMcps(input.required_mcps),
    defaultDbProfileId: String(input.default_db_profile_id || "local").trim().toLowerCase() || "local",
    pinned: Boolean(input.pinned),
    sourceThreadId: input.source_thread_id || null,
    sourceMessageId: input.source_message_id || null,
    runHistory: [],
  });
  return formatPlaybook(doc);
}

export async function updatePlaybook(userId, playbookId, patch = {}) {
  const doc = await getPlaybook(userId, playbookId);
  if (patch.title != null) {
    const cleanTitle = String(patch.title).trim().slice(0, 120);
    if (!cleanTitle) throw new HttpError(400, "title cannot be empty.");
    doc.title = cleanTitle;
  }
  if (patch.description != null) {
    doc.description = String(patch.description).trim().slice(0, 400);
  }
  if (patch.prompt_template != null) {
    const cleanTpl = String(patch.prompt_template).trim().slice(0, 8000);
    if (!cleanTpl) throw new HttpError(400, "prompt_template cannot be empty.");
    doc.promptTemplate = cleanTpl;
    doc.inputSchema = normalizeInputSchema(cleanTpl, patch.input_schema ?? doc.inputSchema);
  } else if (patch.input_schema != null) {
    doc.inputSchema = normalizeInputSchema(doc.promptTemplate, patch.input_schema);
  }
  if (patch.required_mcps != null) doc.requiredMcps = normalizeMcps(patch.required_mcps);
  if (patch.default_db_profile_id != null) {
    doc.defaultDbProfileId = String(patch.default_db_profile_id).trim().toLowerCase() || "local";
  }
  if (typeof patch.pinned === "boolean") doc.pinned = patch.pinned;

  await doc.save();
  return formatPlaybook(doc);
}

export async function deletePlaybook(userId, playbookId) {
  const deleted = await Playbook.findOneAndDelete({ userId, playbookId });
  if (!deleted) throw new HttpError(404, "Playbook not found.");
  return { deleted: true, playbook_id: playbookId };
}

export function renderPromptTemplate(template, inputSchema, variables = {}) {
  const resolved = {};
  for (const field of inputSchema || []) {
    const val = variables?.[field.name] ?? field.defaultValue ?? "";
    const strVal = String(val).trim();
    if (field.required !== false && !strVal) {
      throw new HttpError(400, `Missing required playbook input: '${field.label || field.name}'.`);
    }
    resolved[field.name] = strVal;
  }
  const rendered = String(template).replace(VAR_RE, (_, name) => resolved[name] ?? "");
  return { rendered, resolved };
}

export async function startRun(userId, playbookId, input = {}) {
  const doc = await getPlaybook(userId, playbookId);
  const { rendered, resolved } = renderPromptTemplate(
    doc.promptTemplate,
    doc.inputSchema,
    input.variables || {}
  );
  const runId = crypto.randomUUID().replace(/-/g, "");
  const threadId = String(input.thread_id || crypto.randomUUID());
  const entry = {
    runId,
    threadId,
    variables: resolved,
    renderedPrompt: rendered,
    status: "running",
    summary: "",
    startedAt: new Date(),
    finishedAt: null,
  };
  doc.runHistory = [entry, ...(doc.runHistory || [])].slice(0, MAX_RUN_HISTORY);
  await doc.save();
  return {
    playbook: formatPlaybook(doc),
    run: {
      run_id: entry.runId,
      thread_id: entry.threadId,
      variables: entry.variables,
      rendered_prompt: entry.renderedPrompt,
      status: entry.status,
      summary: entry.summary,
      started_at: entry.startedAt,
      finished_at: entry.finishedAt,
    },
    rendered_prompt: rendered,
  };
}

export async function updateRun(userId, playbookId, runId, patch = {}) {
  const doc = await getPlaybook(userId, playbookId);
  const idx = (doc.runHistory || []).findIndex((r) => r.runId === runId);
  if (idx === -1) throw new HttpError(404, "Playbook run not found.");
  if (patch.status && ALLOWED_RUN_STATUSES.has(patch.status)) {
    doc.runHistory[idx].status = patch.status;
    if (patch.status !== "running") doc.runHistory[idx].finishedAt = new Date();
  }
  if (patch.summary != null) {
    doc.runHistory[idx].summary = String(patch.summary).replace(/\s+/g, " ").trim().slice(0, 300);
  }
  await doc.save();
  return formatPlaybook(doc);
}
