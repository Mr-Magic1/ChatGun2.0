import crypto from "crypto";
import GeneratedFile from "../models/fileSchema.js";
import Message from "../models/messageSchema.js";
import Thread from "../models/threadSchema.js";
import aiService from "../services/aiService.js";
import { deleteCloudFile } from "../services/cloudStorage.js";
import { escapeRegex, formatMessage, formatThread, sendError } from "../utils/helpers.js";

// GET /api/threads
export async function getThreads(req, res) {
  try {
    const includeArchived = req.query.archived === "true";
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const escaped = escapeRegex(req.query.search);

    const query = includeArchived ? {} : { isArchived: false };
    if (escaped) {
      query.$or = [
        { title: { $regex: escaped, $options: "i" } },
        { lastMessage: { $regex: escaped, $options: "i" } },
      ];
    }

    const [docs, total] = await Promise.all([
      Thread.find(query)
        .sort({ updatedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Thread.countDocuments(query),
    ]);

    return res.status(200).json({
      success: true,
      total_threads: total,
      page,
      limit,
      threads: docs.map(formatThread),
    });
  } catch (err) {
    return sendError(res, "Get Threads Error", err, "Unable to fetch threads");
  }
}

// POST /api/threads
export async function createThread(req, res) {
  try {
    const rawId = req.body?.thread_id ?? req.body?.threadId;
    const threadId =
      typeof rawId === "string" && rawId.trim() ? rawId.trim() : crypto.randomUUID();
    const title =
      typeof req.body?.title === "string" && req.body.title.trim()
        ? req.body.title.trim().slice(0, 120)
        : "New Chat";

    const thread =
      (await Thread.findOne({ threadId }).lean()) ||
      (await Thread.create({ threadId, title })).toObject();

    return res.status(200).json({ success: true, thread: formatThread(thread) });
  } catch (err) {
    return sendError(res, "Create Thread Error", err, "Unable to create thread");
  }
}

// GET /api/threads/:threadId
export async function getThreadById(req, res) {
  try {
    const { threadId } = req.params;
    const thread = await Thread.findOne({ threadId }).lean();
    if (!thread) {
      return res.status(404).json({ success: false, message: "Thread not found" });
    }

    const messages = await Message.find({ threadId }).sort({ createdAt: 1 }).lean();
    let memoryMessageCount = messages.length;
    let memory = null;
    try {
      const memRes = await aiService.get(`/memory/${encodeURIComponent(threadId)}`, {
        timeout: 3000,
      });
      if (typeof memRes.data?.memory_message_count === "number") {
        memoryMessageCount = memRes.data.memory_message_count;
      }
      if (memRes.data?.memory) {
        memory = memRes.data.memory;
      }
    } catch {
      // Non-fatal if AI service is temporarily unreachable
    }

    return res.status(200).json({
      success: true,
      thread: formatThread(thread),
      messages: messages.map(formatMessage),
      memory_message_count: memoryMessageCount,
      memory,
    });
  } catch (err) {
    return sendError(res, "Get Thread History Error", err, "Unable to fetch thread history");
  }
}

// PATCH /api/threads/:threadId
export async function renameThread(req, res) {
  try {
    const { threadId } = req.params;
    const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    const isArchived =
      typeof req.body?.is_archived === "boolean" ? req.body.is_archived : undefined;

    if (!title && isArchived === undefined) {
      return res
        .status(400)
        .json({ success: false, message: "Provide a valid title or is_archived flag" });
    }
    if (title.length > 120) {
      return res
        .status(400)
        .json({ success: false, message: "Title cannot exceed 120 characters" });
    }

    const update = {};
    if (title) update.title = title;
    if (isArchived !== undefined) update.isArchived = isArchived;

    const updated = await Thread.findOneAndUpdate(
      { threadId },
      { $set: update },
      { returnDocument: "after" }
    ).lean();

    if (!updated) {
      return res.status(404).json({ success: false, message: "Thread not found" });
    }
    return res.status(200).json({ success: true, thread: formatThread(updated) });
  } catch (err) {
    return sendError(res, "Update Thread Error", err, "Unable to update thread");
  }
}

// DELETE /api/threads/:threadId
export async function deleteThread(req, res) {
  try {
    const { threadId } = req.params;
    const deleted = await Thread.findOneAndDelete({ threadId }).lean();
    if (!deleted) {
      return res.status(404).json({ success: false, message: "Thread not found" });
    }

    await Message.deleteMany({ threadId });

    if (req.query.deleteFiles === "true") {
      const files = await GeneratedFile.find({ threadId }).lean();
      await Promise.all(files.map((f) => deleteCloudFile(f.storagePath)));
      await GeneratedFile.deleteMany({ threadId });
    }

    try {
      await Promise.all([
        aiService.delete(`/memory/${encodeURIComponent(threadId)}`, { timeout: 5000 }),
        aiService.delete(`/rag/thread/${encodeURIComponent(threadId)}`, { timeout: 5000 }),
      ]);
    } catch (memErr) {
      console.warn("AI memory/RAG cleanup skipped:", memErr.message);
    }

    return res.status(200).json({
      success: true,
      message: "Thread deleted successfully",
      thread_id: threadId,
    });
  } catch (err) {
    return sendError(res, "Delete Thread Error", err, "Unable to delete thread");
  }
}
