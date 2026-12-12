import crypto from "crypto";
import GeneratedFile from "../models/fileSchema.js";
import Message from "../models/messageSchema.js";
import Thread from "../models/threadSchema.js";
import aiService from "../services/aiService.js";
import { uploadFileToCloud } from "../services/cloudStorage.js";

function truncate(text, maxLen) {
  const cleaned = String(text || "").replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 3).trimEnd()}...`;
}

function parseChatInput(body) {
  const message = typeof body?.message === "string" ? body.message.trim() : "";
  const rawThread = body?.thread_id ?? body?.threadId;
  const threadId =
    typeof rawThread === "string" && rawThread.trim()
      ? rawThread.trim()
      : crypto.randomUUID();

  if (!message || message.length > 10000) {
    return { error: "message must be between 1 and 10000 characters" };
  }
  if (threadId.length > 200) {
    return { error: "thread_id must be at most 200 characters" };
  }
  return { message, threadId };
}

async function upsertThreadTurn({ threadId, userMessage, assistantMessage, intent, fileMeta }) {
  const preview = truncate(assistantMessage || userMessage, 220);
  let thread = await Thread.findOne({ threadId });
  if (!thread) {
    thread = await Thread.create({
      threadId,
      title: truncate(userMessage, 50) || "New Chat",
      lastMessage: preview,
      lastIntent: intent || null,
      messageCount: 2,
    });
  } else {
    thread.lastMessage = preview;
    thread.lastIntent = intent || thread.lastIntent;
    thread.messageCount = (thread.messageCount || 0) + 2;
    await thread.save();
  }

  await Message.insertMany([
    {
      messageId: crypto.randomUUID().replace(/-/g, ""),
      threadId,
      role: "user",
      content: userMessage,
    },
    {
      messageId: crypto.randomUUID().replace(/-/g, ""),
      threadId,
      role: "assistant",
      content: assistantMessage,
      intent: intent || null,
      fileId: fileMeta?.fileId || null,
      fileType: fileMeta?.fileType || null,
      fileName: fileMeta?.filename || null,
      displayName: fileMeta?.displayName || null,
      cloudUrl: fileMeta?.cloudUrl || null,
      previewUrl: fileMeta?.fileId ? `/api/files/${fileMeta.fileId}/preview` : null,
      downloadUrl: fileMeta?.fileId ? `/api/files/${fileMeta.fileId}/download` : null,
    },
  ]);
  return thread;
}

// POST /api/chat
export async function sendChat(req, res) {
  const { message, threadId, error } = parseChatInput(req.body);
  if (error) return res.status(400).json({ success: false, message: error });

  const startedAt = Date.now();
  try {
    const aiResponse = await aiService.post("/chat", { message, thread_id: threadId });
    const {
      response: responseText = "",
      intent = "chat",
      generated_file: genFile,
      memory = null,
      trace = null,
    } = aiResponse.data || {};

    let savedFile = null;
    if (genFile?.content_base64) {
      const fileId = crypto.randomUUID().replace(/-/g, "");
      const buffer = Buffer.from(genFile.content_base64, "base64");
      const { storagePath, cloudUrl } = await uploadFileToCloud({
        buffer,
        filename: genFile.filename,
        mimeType: genFile.mime_type,
        fileId,
      });

      savedFile = await GeneratedFile.create({
        fileId,
        threadId,
        filename: genFile.filename,
        displayName: genFile.display_name || genFile.filename,
        fileType: genFile.file_type,
        mimeType: genFile.mime_type,
        fileSize: genFile.file_size ?? buffer.length,
        storageProvider: "cloudinary",
        storagePath,
        cloudUrl,
      });
    }

    const thread = await upsertThreadTurn({
      threadId,
      userMessage: message,
      assistantMessage: responseText || "Done.",
      intent,
      fileMeta: savedFile,
    });

    return res.status(200).json({
      success: true,
      response: responseText,
      thread_id: threadId,
      thread_title: thread.title,
      intent,
      file_id: savedFile?.fileId || null,
      file_type: savedFile?.fileType || null,
      file_name: savedFile?.filename || null,
      display_name: savedFile?.displayName || null,
      cloud_url: savedFile?.cloudUrl || null,
      preview_url: savedFile ? `/api/files/${savedFile.fileId}/preview` : null,
      download_url: savedFile ? `/api/files/${savedFile.fileId}/download` : null,
      debug_flow: {
        gateway_route: "POST /api/chat -> POST /chat",
        duration_ms: Date.now() - startedAt,
        intent,
        nodes_executed: trace?.nodes_executed || ["supervisor", intent],
        llm_model: trace?.llm_model || "gemini-3.5-flash-lite",
        memory: memory || {
          total_messages: thread.messageCount,
          summarized_count: 0,
          active_window_count: thread.messageCount,
          summary_threshold: 10,
          summarized_now: false,
          summary: "",
        },
        stores: [
          "MongoDB (ChatGun): threads & messages collections",
          "SQLite (chatgun_checkpoints.sqlite): LangGraph short-term memory",
          ...(savedFile
            ? ["Cloudinary: uploaded asset", "MongoDB (ChatGun): generatedfiles collection"]
            : []),
        ],
        mongo_thread_messages: thread.messageCount,
        file_storage: savedFile
          ? { provider: "cloudinary", file_id: savedFile.fileId, cloud_url: savedFile.cloudUrl }
          : null,
      },
    });
  } catch (err) {
    console.error("Chat Gateway Error:", err.response?.data || err.message);
    return res.status(err.response?.status || 502).json({
      success: false,
      message: err.response?.data?.detail || err.message || "Failed to process chat request",
    });
  }
}

// POST /api/chat/stream
export async function streamChat(req, res) {
  const { message, threadId, error } = parseChatInput(req.body);
  if (error) return res.status(400).json({ success: false, message: error });

  try {
    const aiStreamRes = await aiService.post(
      "/chat/stream",
      { message, thread_id: threadId },
      { responseType: "stream" }
    );

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Transfer-Encoding", "chunked");

    const chunks = [];
    aiStreamRes.data.on("data", (chunk) => {
      chunks.push(chunk.toString("utf8"));
      res.write(chunk);
    });

    aiStreamRes.data.on("end", async () => {
      res.end();
      const fullText = chunks.join("");
      if (fullText) {
        try {
          await upsertThreadTurn({
            threadId,
            userMessage: message,
            assistantMessage: fullText,
            intent: null,
            fileMeta: null,
          });
        } catch (persistErr) {
          console.error("Stream thread persist error:", persistErr.message);
        }
      }
    });

    aiStreamRes.data.on("error", (err) => {
      console.error("AI stream error:", err.message);
      res.end();
    });
  } catch (err) {
    console.error("Stream Gateway Error:", err.response?.data || err.message);
    return res.status(err.response?.status || 502).json({
      success: false,
      message: err.response?.data?.detail || err.message || "Stream unavailable",
    });
  }
}
