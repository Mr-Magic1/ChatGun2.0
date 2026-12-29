import crypto from "crypto";
import Message from "../models/messageSchema.js";
import Thread from "../models/threadSchema.js";
import * as files from "../services/fileService.js";
import * as dbProfiles from "../services/dbProfileService.js";
import { ensureThread, findThread, forkThread, listBranches, removeThread } from "../services/threadService.js";
import { formatFileRecord, formatMessage, formatThread } from "../utils/helpers.js";
import { HttpError } from "../utils/httpError.js";

const attachedResponse = (res, docs) =>
  res.json({ success: true, files: docs.map(formatFileRecord) });

export async function getThreads(req, res) {
  const threads = await Thread.find({ userId: req.userId, isArchived: false })
    .sort({ updatedAt: -1 })
    .limit(100);
  res.json({ success: true, total_threads: threads.length, threads: threads.map(formatThread) });
}

export async function createThread(req, res) {
  const incognito = typeof req.body?.incognito === "boolean" ? req.body.incognito : undefined;
  const thread = await ensureThread(
    req.userId,
    req.body?.thread_id || crypto.randomUUID(),
    { incognito }
  );
  res.json({ success: true, thread: formatThread(thread) });
}

export async function getThreadById(req, res) {
  const { userId } = req;
  const { threadId } = req.params;
  const thread = await findThread(userId, threadId);
  const [messages, attached, branches] = await Promise.all([
    Message.find({ userId, threadId }).sort({ createdAt: 1 }),
    files.listAttached(userId, threadId),
    listBranches(userId, thread),
  ]);
  res.json({
    success: true,
    thread: formatThread(thread),
    messages: messages.map(formatMessage),
    files: attached.map(formatFileRecord),
    branches,
    memory: thread.memory,
    memory_message_count: messages.length,
  });
}

export async function fork(req, res) {
  const { thread, messages, branches } = await forkThread(
    req.userId,
    req.params.threadId,
    req.body?.message_id
  );
  res.status(201).json({
    success: true,
    thread: formatThread(thread),
    messages: messages.map(formatMessage),
    branches,
  });
}

export async function renameThread(req, res) {
  const title = String(req.body?.title || "").trim().slice(0, 120);
  if (!title) throw new HttpError(400, "Title is required");
  const thread = await findThread(req.userId, req.params.threadId);
  await Thread.updateOne({ userId: req.userId, threadId: thread.threadId }, { $set: { title } });
  res.json({ success: true, thread: { ...formatThread(thread.toObject()), title } });
}

export async function deleteThread(req, res) {
  await removeThread(req.userId, req.params.threadId);
  res.json({ success: true, thread_id: req.params.threadId });
}

export async function setDbProfile(req, res) {
  const profileId = String(req.body?.db_profile_id || "local").trim().toLowerCase() || "local";
  const owned = await dbProfiles.listProfiles(req.userId);
  if (!owned.some((p) => p.profile_id === profileId)) {
    throw new HttpError(404, `MongoDB profile '${profileId}' not found.`);
  }
  const thread = await ensureThread(req.userId, req.params.threadId);
  await Thread.updateOne(
    { userId: req.userId, threadId: thread.threadId },
    { $set: { dbProfileId: profileId } }
  );
  res.json({
    success: true,
    thread: { ...formatThread(thread.toObject()), db_profile_id: profileId },
  });
}

export async function setIncognito(req, res) {
  if (typeof req.body?.incognito !== "boolean") {
    throw new HttpError(400, "incognito must be a boolean.");
  }
  const thread = await ensureThread(req.userId, req.params.threadId);
  await Thread.updateOne(
    { userId: req.userId, threadId: thread.threadId },
    { $set: { incognito: req.body.incognito } }
  );
  res.json({
    success: true,
    thread: { ...formatThread(thread.toObject()), incognito: req.body.incognito },
  });
}

export async function setPrivacy(req, res) {
  const patch = {};
  if (typeof req.body?.local_only === "boolean") patch.localOnly = req.body.local_only;
  if (typeof req.body?.llm_provider === "string") {
    const clean = req.body.llm_provider.trim().toLowerCase();
    if (clean && !["gemini", "openai", "anthropic", "ollama", "lmstudio"].includes(clean)) {
      throw new HttpError(400, "Unsupported llm_provider.");
    }
    patch.llmProvider = clean;
  }
  if (!Object.keys(patch).length) {
    throw new HttpError(400, "Provide local_only and/or llm_provider.");
  }
  const thread = await ensureThread(req.userId, req.params.threadId);
  await Thread.updateOne({ userId: req.userId, threadId: thread.threadId }, { $set: patch });
  const updated = { ...formatThread(thread.toObject()) };
  if ("localOnly" in patch) updated.local_only = patch.localOnly;
  if ("llmProvider" in patch) updated.llm_provider = patch.llmProvider;
  res.json({ success: true, thread: updated });
}

export async function attachFiles(req, res) {
  attachedResponse(res, await files.attachFiles(req.userId, req.params.threadId, req.body?.file_ids));
}

export async function detachFile(req, res) {
  const { threadId, fileId } = req.params;
  attachedResponse(res, await files.detachFile(req.userId, threadId, fileId));
}
