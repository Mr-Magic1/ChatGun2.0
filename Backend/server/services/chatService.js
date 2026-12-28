import Message from "../models/messageSchema.js";
import Thread from "../models/threadSchema.js";
import { newId, saveFile } from "./fileService.js";
import { recordMemoryUsage } from "./memoryService.js";

const clip = (text, max) => String(text).replace(/\s+/g, " ").trim().slice(0, max);

// Route names the frontend already knows
export function toIntent({ route, file_mode }) {
  if (route === "chat" && file_mode && file_mode !== "none") return "rag";
  return route === "calculate" ? "calculation" : route;
}

// Called once the AI service reports "done": save the file, the messages and the chat
export async function finishTurn({
  userId,
  thread,
  message,
  done,
  responseOverride = null,
  memorySaved = null,
  forgetCandidates = [],
}) {
  const { threadId } = thread;
  const artifact = done.artifact;
  const file = artifact
    ? await saveFile(userId, Buffer.from(artifact.content_base64, "base64"), {
        filename: artifact.filename,
        displayName: artifact.display_name,
        fileType: artifact.file_type,
        mimeType: artifact.mime_type,
        source: "generated",
        threadId,
      })
    : null;

  const intent = done.sources.length && done.route === "chat" ? "rag" : toIntent(done);
  const fileFields = file && {
    fileId: file.fileId,
    fileType: file.fileType,
    fileName: file.filename,
    displayName: file.displayName,
    previewUrl: `/api/files/${file.fileId}/preview`,
    downloadUrl: `/api/files/${file.fileId}/download`,
  };
  const response = responseOverride || done.response || "Done.";
  const memoriesUsed = (done.memories_used || []).map((m) => ({
    memory_id: m.memory_id,
    type: m.type || "semantic",
    content: m.content || "",
    scope: m.scope || "global",
    sensitivity: m.sensitivity || "standard",
    pinned: Boolean(m.pinned),
  }));
  const userMessageId = newId();

  const formattedSources = (done.sources || []).map((s) => ({
    file_id: s.file_id,
    filename: s.name,
    file_type: s.file_type || "pdf",
    page: s.page,
    char_start: s.char_start ?? null,
    char_end: s.char_end ?? null,
    line_start: s.line_start ?? null,
    line_end: s.line_end ?? null,
    excerpt: s.excerpt || "",
    vector_score: s.vector_score ?? null,
    bm25_score: s.bm25_score ?? null,
    rrf_score: s.rrf_score ?? null,
    rerank_score: s.rerank_score ?? null,
    matched_by: s.matched_by || [],
  }));

  await Message.insertMany([
    { messageId: userMessageId, userId, threadId, role: "user", content: message },
    {
      messageId: newId(),
      userId,
      threadId,
      role: "assistant",
      content: response,
      intent,
      ...fileFields,
      ragSources: formattedSources.map((s) => ({
        fileId: s.file_id,
        filename: s.filename,
        fileType: s.file_type,
        page: s.page,
        charStart: s.char_start,
        charEnd: s.char_end,
        lineStart: s.line_start,
        lineEnd: s.line_end,
        excerpt: s.excerpt,
        vectorScore: s.vector_score,
        bm25Score: s.bm25_score,
        rrfScore: s.rrf_score,
        rerankScore: s.rerank_score,
        matchedBy: s.matched_by,
      })),
      pendingApprovals: done.pending_approvals || [],
      memoriesUsed: memoriesUsed.map((m) => ({
        memoryId: m.memory_id,
        type: m.type,
        content: m.content,
        scope: m.scope,
        sensitivity: m.sensitivity,
        pinned: m.pinned,
      })),
    },
  ]);

  if (memoriesUsed.length) {
    try {
      await recordMemoryUsage(userId, memoriesUsed.map((m) => m.memory_id));
    } catch (err) {
      console.warn("LTM usage update skipped:", err.message);
    }
  }

  const count = thread.messageCount + 2;
  const window = done.memory.messages_in_window;
  const memory = {
    total_messages: count,
    active_window_count: window,
    summarized_count: Math.max(0, count - window),
    summary_threshold: done.memory.summary_threshold ?? 12,
    summary: done.memory.summary,
    summarized_now: done.memory.summarized_now,
  };
  const title = thread.title === "New Chat" ? clip(message, 50) || "New Chat" : thread.title;
  await Thread.updateOne(
    { userId, threadId },
    {
      $set: { title, memory, messageCount: count, lastMessage: clip(response, 220), lastIntent: intent },
    }
  );

  return {
    success: true,
    response,
    thread_id: threadId,
    thread_title: title,
    user_message_id: userMessageId,
    intent,
    file_id: file?.fileId || null,
    file_type: file?.fileType || null,
    file_name: file?.filename || null,
    display_name: file?.displayName || null,
    preview_url: fileFields?.previewUrl || null,
    download_url: fileFields?.downloadUrl || null,
    rag_sources: formattedSources,
    pending_approvals: done.pending_approvals || [],
    memories_used: memoriesUsed,
    memory_saved: memorySaved,
    forget_candidates: forgetCandidates,
    debug_flow: { intent, nodes_executed: done.nodes_executed, memory },
  };
}
