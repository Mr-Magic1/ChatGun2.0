import crypto from "crypto";
import os from "os";
import cron from "node-cron";
import Schedule from "../models/scheduleSchema.js";
import Thread from "../models/threadSchema.js";
import { HttpError } from "../utils/httpError.js";
import { readSse } from "../utils/sse.js";
import ai from "./aiService.js";
import { finishTurn } from "./chatService.js";
import { resolveProfileForInternal } from "./dbProfileService.js";
import { getPinnedForContext } from "./memoryService.js";
import { getPlaybook, renderPromptTemplate, startRun, updateRun } from "./playbookService.js";
import { ensureThread } from "./threadService.js";

export const CRON_PRESETS = {
  hourly: "0 * * * *",
  daily: "0 9 * * *",
  weekly: "0 9 * * 1",
  monthly: "0 9 1 * *",
};

const INSTANCE_ID = `${os.hostname()}-${process.pid}`;
const LOCK_STALE_MS = 15 * 60 * 1000;
let cronTask = null;

function parseField(expr, min, max, isDow = false) {
  const allowed = new Set();
  for (const part of String(expr).split(",")) {
    const seg = part.trim();
    if (!seg) return null;
    const [rangePart, stepPart] = seg.split("/");
    const step = stepPart ? Number.parseInt(stepPart, 10) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;

    let start = min;
    let end = max;
    if (rangePart !== "*") {
      if (rangePart.includes("-")) {
        const [a, b] = rangePart.split("-").map((x) => Number.parseInt(x, 10));
        if (!Number.isInteger(a) || !Number.isInteger(b) || a > b) return null;
        start = a;
        end = b;
      } else {
        const v = Number.parseInt(rangePart, 10);
        if (!Number.isInteger(v)) return null;
        start = v;
        end = stepPart ? max : v;
      }
    }
    for (let v = start; v <= end; v += step) {
      const normalized = isDow && v === 7 ? 0 : v;
      if (normalized >= min && normalized <= max) allowed.add(normalized);
    }
  }
  return allowed.size ? allowed : null;
}

export function validateCronExpression(expr) {
  const clean = String(expr || "").trim();
  const parts = clean.split(/\s+/);
  if (parts.length !== 5) return false;
  if (!cron.validate(clean)) return false;
  return Boolean(
    parseField(parts[0], 0, 59) &&
      parseField(parts[1], 0, 23) &&
      parseField(parts[2], 1, 31) &&
      parseField(parts[3], 1, 12) &&
      parseField(parts[4], 0, 6, true)
  );
}

export function computeNextRunAt(expr, fromDate = new Date()) {
  const parts = String(expr || "").trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const mins = parseField(parts[0], 0, 59);
  const hours = parseField(parts[1], 0, 23);
  const doms = parseField(parts[2], 1, 31);
  const months = parseField(parts[3], 1, 12);
  const dows = parseField(parts[4], 0, 6, true);
  if (!mins || !hours || !doms || !months || !dows) return null;

  const domWild = parts[2] === "*";
  const dowWild = parts[4] === "*";
  const cursor = new Date(fromDate.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);

  const maxSteps = 366 * 24 * 60;
  for (let i = 0; i < maxSteps; i += 1) {
    if (!months.has(cursor.getMonth() + 1)) {
      cursor.setMonth(cursor.getMonth() + 1, 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    const domMatch = doms.has(cursor.getDate());
    const dowMatch = dows.has(cursor.getDay());
    const dayOk = domWild && dowWild ? true : domWild ? dowMatch : dowWild ? domMatch : domMatch || dowMatch;
    if (!dayOk) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }
    if (!hours.has(cursor.getHours())) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (!mins.has(cursor.getMinutes())) {
      cursor.setMinutes(cursor.getMinutes() + 1, 0, 0);
      continue;
    }
    return new Date(cursor.getTime());
  }
  return null;
}

function resolveCron(input = {}) {
  const preset = ["hourly", "daily", "weekly", "monthly", "custom"].includes(input.preset)
    ? input.preset
    : "custom";
  const expr = preset !== "custom" ? CRON_PRESETS[preset] : String(input.cron_expression || "").trim();
  if (!validateCronExpression(expr)) {
    throw new HttpError(400, "Invalid 5-field cron expression (e.g. '0 9 * * 1').");
  }
  return { preset, cronExpression: expr };
}

export function formatSchedule(doc) {
  return {
    schedule_id: doc.scheduleId,
    title: doc.title,
    description: doc.description || "",
    kind: doc.kind,
    playbook_id: doc.playbookId || null,
    variables: doc.variables || {},
    prompt_template: doc.promptTemplate || "",
    db_profile_id: doc.dbProfileId || "local",
    preset: doc.preset,
    cron_expression: doc.cronExpression,
    enabled: Boolean(doc.enabled),
    is_running: Boolean(doc.lockedAt && Date.now() - new Date(doc.lockedAt).getTime() < LOCK_STALE_MS),
    last_run_at: doc.lastRunAt || null,
    next_run_at: doc.enabled ? doc.nextRunAt || computeNextRunAt(doc.cronExpression) : null,
    last_status: doc.lastStatus || "never",
    last_error: doc.lastError || "",
    last_thread_id: doc.lastThreadId || null,
    last_summary: doc.lastSummary || "",
    last_pending_approvals_count: doc.lastPendingApprovalsCount || 0,
    failure_count: doc.failureCount || 0,
    created_at: doc.createdAt,
    updated_at: doc.updatedAt,
  };
}

export async function listSchedules(userId) {
  const docs = await Schedule.find({ userId }).sort({ updatedAt: -1 }).limit(100);
  return docs.map(formatSchedule);
}

export async function createSchedule(userId, input = {}) {
  const title = String(input.title || "").trim().slice(0, 120);
  if (!title) throw new HttpError(400, "title is required.");

  const kind = input.kind === "playbook" ? "playbook" : "prompt";
  let playbookId = null;
  let promptTemplate = "";
  const variables = input.variables && typeof input.variables === "object" ? input.variables : {};

  if (kind === "playbook") {
    if (!input.playbook_id) throw new HttpError(400, "playbook_id is required when kind is 'playbook'.");
    const pb = await getPlaybook(userId, String(input.playbook_id));
    renderPromptTemplate(pb.promptTemplate, pb.inputSchema, variables);
    playbookId = pb.playbookId;
    promptTemplate = pb.promptTemplate;
  } else {
    promptTemplate = String(input.prompt_template || "").trim().slice(0, 8000);
    if (!promptTemplate) throw new HttpError(400, "prompt_template is required when kind is 'prompt'.");
  }

  const { preset, cronExpression } = resolveCron(input);
  const enabled = input.enabled !== false;
  const doc = await Schedule.create({
    scheduleId: crypto.randomUUID().replace(/-/g, ""),
    userId,
    title,
    description: String(input.description || "").trim().slice(0, 400),
    kind,
    playbookId,
    variables,
    promptTemplate,
    dbProfileId: String(input.db_profile_id || "local").trim().toLowerCase() || "local",
    preset,
    cronExpression,
    enabled,
    nextRunAt: enabled ? computeNextRunAt(cronExpression) : null,
  });
  return formatSchedule(doc);
}

export async function updateSchedule(userId, scheduleId, patch = {}) {
  const doc = await Schedule.findOne({ userId, scheduleId });
  if (!doc) throw new HttpError(404, "Schedule not found.");

  if (patch.title != null) {
    const clean = String(patch.title).trim().slice(0, 120);
    if (!clean) throw new HttpError(400, "title cannot be empty.");
    doc.title = clean;
  }
  if (patch.description != null) doc.description = String(patch.description).trim().slice(0, 400);
  if (patch.db_profile_id != null) {
    doc.dbProfileId = String(patch.db_profile_id).trim().toLowerCase() || "local";
  }
  if (patch.variables != null && typeof patch.variables === "object") {
    doc.variables = patch.variables;
  }
  if (patch.prompt_template != null && doc.kind === "prompt") {
    const cleanTpl = String(patch.prompt_template).trim().slice(0, 8000);
    if (!cleanTpl) throw new HttpError(400, "prompt_template cannot be empty.");
    doc.promptTemplate = cleanTpl;
  }
  if (patch.preset != null || patch.cron_expression != null) {
    const { preset, cronExpression } = resolveCron({
      preset: patch.preset ?? doc.preset,
      cron_expression: patch.cron_expression ?? doc.cronExpression,
    });
    doc.preset = preset;
    doc.cronExpression = cronExpression;
  }
  if (typeof patch.enabled === "boolean") {
    doc.enabled = patch.enabled;
  }
  doc.nextRunAt = doc.enabled ? computeNextRunAt(doc.cronExpression) : null;
  await doc.save();
  return formatSchedule(doc);
}

export async function deleteSchedule(userId, scheduleId) {
  const deleted = await Schedule.findOneAndDelete({ userId, scheduleId });
  if (!deleted) throw new HttpError(404, "Schedule not found.");
  return { deleted: true, schedule_id: scheduleId };
}

export async function acquireScheduleLock(scheduleId) {
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - LOCK_STALE_MS);
  return Schedule.findOneAndUpdate(
    {
      scheduleId,
      $or: [{ lockedAt: null }, { lockedAt: { $lt: staleCutoff } }],
    },
    {
      $set: {
        lockedAt: now,
        lockOwner: INSTANCE_ID,
        lastStatus: "running",
      },
    },
    { returnDocument: "after" }
  );
}

export async function executeSchedule(scheduleId, { trigger = "cron" } = {}) {
  const locked = await acquireScheduleLock(scheduleId);
  if (!locked) {
    if (trigger === "manual") throw new HttpError(409, "Schedule is already running.");
    return null;
  }

  const { userId } = locked;
  const threadId = crypto.randomUUID();
  let playbookRunId = null;
  let lastStatus = "failed";
  let lastError = "";
  let lastSummary = "";
  let pendingCount = 0;

  let resultSchedule = null;
  try {
    let promptText = locked.promptTemplate;
    if (locked.kind === "playbook" && locked.playbookId) {
      const started = await startRun(userId, locked.playbookId, {
        variables: locked.variables || {},
        thread_id: threadId,
      });
      playbookRunId = started.run.run_id;
      promptText = started.rendered_prompt;
    }

    const thread = await ensureThread(userId, threadId);
    const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
    await Thread.updateOne(
      { userId, threadId },
      {
        $set: {
          title: `[Scheduled] ${locked.title} (${stamp})`.slice(0, 120),
          dbProfileId: locked.dbProfileId || "local",
        },
      }
    );

    const safePrompt = `${promptText}\n\n[Autonomous Scheduled Brief Policy: Gather read-only data and generate any requested reports/artifacts. Do NOT auto-execute write/modification/send actions; any proposed writes must be queued for human approval in the Approvals Inbox.]`;
    const [dbProfile, pinnedMemories] = await Promise.all([
      resolveProfileForInternal(userId, locked.dbProfileId || "local"),
      getPinnedForContext(userId, locked.dbProfileId || "local", threadId, {
        includeLocalOnly: false,
      }),
    ]);

    const upstream = await ai.post(
      "/chat/stream",
      {
        message: safePrompt,
        thread_id: threadId,
        user_id: userId,
        files: [],
        db_profile_id: locked.dbProfileId || "local",
        db_profile: dbProfile,
        dry_run: false,
        incognito: false,
        pinned_memories: pinnedMemories,
        allow_local_only_memories: false,
      },
      { responseType: "stream", timeout: 180000 }
    );

    let donePayload = null;
    for await (const { event, data } of readSse(upstream.data)) {
      if (event === "done") donePayload = data;
      else if (event === "error") throw new Error(data?.message || "Scheduled AI turn failed.");
    }
    if (!donePayload) throw new Error("Scheduled AI turn ended without a completion event.");

    await finishTurn({
      userId,
      thread,
      message: promptText,
      done: donePayload,
    });

    pendingCount = Array.isArray(donePayload.pending_approvals) ? donePayload.pending_approvals.length : 0;
    lastSummary = String(donePayload.response || "").replace(/\s+/g, " ").trim().slice(0, 260);
    lastStatus = pendingCount > 0 || donePayload.plan_paused ? "paused_hitl" : "success";

    if (playbookRunId && locked.playbookId) {
      await updateRun(userId, locked.playbookId, playbookRunId, {
        status: lastStatus === "paused_hitl" ? "paused" : "completed",
        summary: lastSummary,
      });
    }
  } catch (err) {
    lastStatus = "failed";
    lastError = String(err?.message || "Scheduled run failed.").slice(0, 400);
    if (playbookRunId && locked.playbookId) {
      await updateRun(userId, locked.playbookId, playbookRunId, {
        status: "failed",
        summary: lastError,
      }).catch(() => {});
    }
  } finally {
    const now = new Date();
    const nextRunAt = locked.enabled ? computeNextRunAt(locked.cronExpression, now) : null;
    const updated = await Schedule.findOneAndUpdate(
      { scheduleId },
      {
        $set: {
          lockedAt: null,
          lockOwner: null,
          lastRunAt: now,
          nextRunAt,
          lastStatus,
          lastError,
          lastThreadId: threadId,
          lastSummary,
          lastPendingApprovalsCount: pendingCount,
          ...(lastStatus === "failed" ? {} : { failureCount: 0 }),
        },
        ...(lastStatus === "failed" ? { $inc: { failureCount: 1 } } : {}),
      },
      { returnDocument: "after" }
    );
    resultSchedule = updated ? formatSchedule(updated) : null;
  }
  return resultSchedule;
}

export async function runScheduleNow(userId, scheduleId) {
  const doc = await Schedule.findOne({ userId, scheduleId });
  if (!doc) throw new HttpError(404, "Schedule not found.");
  return executeSchedule(scheduleId, { trigger: "manual" });
}

export async function tickDueSchedules() {
  const now = new Date();
  const staleCutoff = new Date(now.getTime() - LOCK_STALE_MS);
  const due = await Schedule.find({
    enabled: true,
    nextRunAt: { $lte: now },
    $or: [{ lockedAt: null }, { lockedAt: { $lt: staleCutoff } }],
  })
    .select("scheduleId")
    .limit(10)
    .lean();

  for (const item of due) {
    executeSchedule(item.scheduleId, { trigger: "cron" }).catch((err) => {
      console.error("Scheduled run error:", item.scheduleId, err.message);
    });
  }
  return due.length;
}

export function startScheduler() {
  if (cronTask) return;
  cronTask = cron.schedule("* * * * *", () => {
    tickDueSchedules().catch((err) => console.error("Scheduler tick error:", err.message));
  });
  console.log("Autonomous brief scheduler started (every minute tick).");
}

export function stopScheduler() {
  if (cronTask) {
    cronTask.stop();
    cronTask = null;
  }
}
