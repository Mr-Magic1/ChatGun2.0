import crypto from "crypto";
import Message from "../models/messageSchema.js";
import Thread from "../models/threadSchema.js";
import { HttpError } from "../utils/httpError.js";
import ai from "./aiService.js";

// Creates the chat on first use. Another user's chat behaves as "not found".
export async function ensureThread(userId, threadId, opts = {}) {
  if (typeof threadId !== "string" || !threadId || threadId.length > 200) {
    throw new HttpError(400, "A valid thread_id is required");
  }
  const onInsert = { userId };
  if (typeof opts.incognito === "boolean") onInsert.incognito = opts.incognito;
  const thread = await Thread.findOneAndUpdate(
    { threadId },
    { $setOnInsert: onInsert },
    { upsert: true, returnDocument: "after" }
  );
  if (thread.userId !== userId) throw new HttpError(404, "Chat not found");
  return thread;
}

export async function findThread(userId, threadId) {
  const thread = await Thread.findOne({ userId, threadId });
  if (!thread) throw new HttpError(404, "Chat not found");
  return thread;
}

// Library files stay; only the chat, its messages and its memory are removed
export async function removeThread(userId, threadId) {
  await findThread(userId, threadId);
  try {
    await ai.delete(`/memory/${encodeURIComponent(threadId)}`);
  } catch (err) {
    console.warn("AI memory delete skipped while removing thread:", err.message);
  }
  await Message.deleteMany({ userId, threadId });
  await Thread.deleteOne({ userId, threadId });
}

export async function listBranches(userId, thread) {
  const groupId = thread.branchGroupId;
  if (!groupId) return [];
  const siblings = await Thread.find({ userId, branchGroupId: groupId, isArchived: false })
    .sort({ createdAt: 1 })
    .select("threadId title branchLabel parentThreadId forkFromMessageId messageCount updatedAt")
    .lean();
  return siblings.map((s) => ({
    thread_id: s.threadId,
    title: s.title,
    branch_label: s.branchLabel || "Main",
    parent_thread_id: s.parentThreadId || null,
    fork_from_message_id: s.forkFromMessageId || null,
    message_count: s.messageCount || 0,
    updated_at: s.updatedAt,
  }));
}

export async function forkThread(userId, sourceThreadId, messageId) {
  if (!messageId || typeof messageId !== "string") {
    throw new HttpError(400, "message_id is required to fork a conversation.");
  }
  const source = await findThread(userId, sourceThreadId);
  const allMessages = await Message.find({ userId, threadId: sourceThreadId }).sort({ createdAt: 1 });
  const cutIndex = allMessages.findIndex((m) => m.messageId === messageId);
  if (cutIndex === -1) {
    throw new HttpError(404, "Message not found in this chat.");
  }
  const history = allMessages.slice(0, cutIndex + 1);

  const groupId = source.branchGroupId || source.threadId;
  if (!source.branchGroupId) {
    source.branchGroupId = groupId;
    source.branchLabel = source.branchLabel || "Branch 1";
    await source.save();
  }

  const branchCount = await Thread.countDocuments({ userId, branchGroupId: groupId });
  const branchLabel = `Branch ${branchCount + 1}`;
  const newThreadId = crypto.randomUUID();
  const baseTitle = source.title.replace(/\s*\(Branch \d+\)$/i, "").slice(0, 95);
  const last = history[history.length - 1];

  const newThread = await Thread.create({
    threadId: newThreadId,
    userId,
    title: `${baseTitle} (${branchLabel})`,
    fileIds: [...(source.fileIds || [])],
    dbProfileId: source.dbProfileId || "local",
    incognito: Boolean(source.incognito),
    parentThreadId: source.threadId,
    forkFromMessageId: messageId,
    branchGroupId: groupId,
    branchLabel,
    lastMessage: String(last?.content || "").replace(/\s+/g, " ").trim().slice(0, 220),
    lastIntent: last?.intent || null,
    messageCount: history.length,
    memory: null,
  });

  // Clone messages preserving chain links & attachments/citations/data blocks
  let prevId = null;
  const baseTime = Date.now() - history.length * 10;
  const clones = history.map((m, i) => {
    const clonedId = crypto.randomUUID().replace(/-/g, "");
    const obj = {
      messageId: clonedId,
      userId,
      threadId: newThreadId,
      parentMessageId: prevId,
      branchId: newThreadId,
      role: m.role,
      content: m.content,
      intent: m.intent,
      fileId: m.fileId,
      fileType: m.fileType,
      fileName: m.fileName,
      displayName: m.displayName,
      cloudUrl: m.cloudUrl,
      previewUrl: m.previewUrl,
      downloadUrl: m.downloadUrl,
      ragSources: m.ragSources || [],
      pendingApprovals: [],
      planSteps: m.planSteps || [],
      planPaused: false,
      dataBlocks: m.dataBlocks || [],
      memoriesUsed: m.memoriesUsed || [],
      createdAt: new Date(baseTime + i * 10),
      updatedAt: new Date(baseTime + i * 10),
    };
    prevId = clonedId;
    return obj;
  });
  await Message.insertMany(clones);

  // Seed LangGraph SQLite checkpoint so subsequent turns continue seamlessly from the fork point
  try {
    await ai.post("/memory/seed", {
      thread_id: newThreadId,
      messages: history.map((m) => ({ role: m.role, content: m.content })),
      summary: "",
    });
  } catch (err) {
    console.warn("Fork checkpoint seed skipped:", err.message);
  }

  const branches = await listBranches(userId, newThread);
  return { thread: newThread, messages: clones, branches };
}
