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

function writeSse(res, event, data) {
  if (!res.writableEnded) {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
}

async function upsertThreadTurn({
  threadId,
  userMessage,
  assistantMessage,
  intent,
  fileMeta,
  ragSources = [],
}) {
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
      ragSources: ragSources.map((s) => ({
        fileId: s.file_id,
        filename: s.filename,
        fileType: s.file_type,
      })),
    },
  ]);
  return thread;
}

async function finalizeChatTurn({ threadId, userMessage, aiData, gatewayRoute, startedAt }) {
  const {
    response: responseText = "",
    intent = "chat",
    generated_file: genFile = null,
    rag_sources: ragSources = [],
    memory = null,
    trace = null,
  } = aiData || {};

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
      source: "generated",
      storageProvider: "cloudinary",
      storagePath,
      cloudUrl,
    });
  }

  const thread = await upsertThreadTurn({
    threadId,
    userMessage,
    assistantMessage: responseText || "Done.",
    intent,
    fileMeta: savedFile,
    ragSources,
  });

  return {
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
    rag_sources: ragSources,
    debug_flow: {
      gateway_route: gatewayRoute,
      duration_ms: Date.now() - startedAt,
      intent,
      nodes_executed: trace?.nodes_executed || ["supervisor", intent],
      llm_model: trace?.llm_model || "gemini-3.5-flash-lite",
      rag_sources: ragSources,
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
        ...(intent === "rag" ? ["ChromaDB (chroma_db): vector retrieval"] : []),
        ...(savedFile
          ? ["Cloudinary: uploaded asset", "MongoDB (ChatGun): generatedfiles collection"]
          : []),
      ],
      mongo_thread_messages: thread.messageCount,
      file_storage: savedFile
        ? { provider: "cloudinary", file_id: savedFile.fileId, cloud_url: savedFile.cloudUrl }
        : null,
    },
  };
}

// POST /api/chat
export async function sendChat(req, res) {
  const { message, threadId, error } = parseChatInput(req.body);
  if (error) return res.status(400).json({ success: false, message: error });

  const startedAt = Date.now();
  try {
    const aiResponse = await aiService.post("/chat", { message, thread_id: threadId });
    const payload = await finalizeChatTurn({
      threadId,
      userMessage: message,
      aiData: aiResponse.data,
      gatewayRoute: "POST /api/chat -> POST /chat",
      startedAt,
    });
    return res.status(200).json(payload);
  } catch (err) {
    console.error("Chat Gateway Error:", err.response?.data || err.message);
    return res.status(err.response?.status || 502).json({
      success: false,
      message: err.response?.data?.detail || err.message || "Failed to process chat request",
    });
  }
}

function parseSseFrame(frame) {
  let event = "message";
  const dataLines = [];
  for (const line of frame.split(/\r?\n/)) {
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trim());
    }
  }
  if (!dataLines.length) return null;
  try {
    return { event, data: JSON.parse(dataLines.join("\n")) };
  } catch {
    return null;
  }
}

// POST /api/chat/stream (SSE)
export async function streamChat(req, res) {
  const { message, threadId, error } = parseChatInput(req.body);
  if (error) return res.status(400).json({ success: false, message: error });

  const startedAt = Date.now();
  try {
    const aiStreamRes = await aiService.post(
      "/chat/stream",
      { message, thread_id: threadId },
      { responseType: "stream" }
    );

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    let sseBuffer = "";
    let donePayload = null;
    let streamError = null;
    const fallbackTokens = [];

    req.on("close", () => {
      if (!res.writableEnded) aiStreamRes.data.destroy();
    });

    aiStreamRes.data.on("data", (chunk) => {
      sseBuffer += chunk.toString("utf8");
      const frames = sseBuffer.split(/\r?\n\r?\n/);
      sseBuffer = frames.pop() ?? "";

      for (const frame of frames) {
        const parsed = parseSseFrame(frame);
        if (!parsed) continue;
        if (parsed.event === "token" || parsed.event === "status") {
          if (parsed.event === "token" && parsed.data?.text) {
            fallbackTokens.push(parsed.data.text);
          }
          writeSse(res, parsed.event, parsed.data);
        } else if (parsed.event === "done") {
          donePayload = parsed.data;
        } else if (parsed.event === "error") {
          streamError = parsed.data;
        }
      }
    });

    aiStreamRes.data.on("end", async () => {
      if (sseBuffer.trim()) {
        const parsed = parseSseFrame(sseBuffer);
        if (parsed?.event === "done") donePayload = parsed.data;
        else if (parsed?.event === "error") streamError = parsed.data;
      }

      if (streamError) {
        writeSse(res, "error", streamError);
        return res.end();
      }

      try {
        const aiData = donePayload || {
          response: fallbackTokens.join(""),
          intent: "chat",
        };
        const finalized = await finalizeChatTurn({
          threadId,
          userMessage: message,
          aiData,
          gatewayRoute: "POST /api/chat/stream -> POST /chat/stream",
          startedAt,
        });
        writeSse(res, "done", finalized);
      } catch (err) {
        console.error("Stream finalize error:", err.message);
        writeSse(res, "error", { message: err.message || "Failed to finalize stream" });
      }
      return res.end();
    });

    aiStreamRes.data.on("error", (err) => {
      console.error("AI stream error:", err.message);
      writeSse(res, "error", { message: err.message || "AI stream interrupted" });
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
