import Message from "../models/messageSchema.js";
import Thread from "../models/threadSchema.js";
import { newId, saveFile } from "./fileService.js";

const clip = (text, max) => String(text).replace(/\s+/g, " ").trim().slice(0, max);

// Route names the frontend already knows
export function toIntent({ route, file_mode }) {
  if (route === "chat" && file_mode && file_mode !== "none") return "rag";
  return route === "calculate" ? "calculation" : route;
}

// Called once the AI service reports "done": save the file, the messages and the chat
export async function finishTurn({ userId, thread, message, done }) {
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
  const response = done.response || "Done.";

  await Message.insertMany([
    { messageId: newId(), userId, threadId, role: "user", content: message },
    {
      messageId: newId(),
      userId,
      threadId,
      role: "assistant",
      content: response,
      intent,
      ...fileFields,
      ragSources: done.sources.map((s) => ({
        fileId: s.file_id,
        filename: s.name,
        fileType: "pdf",
        page: s.page,
      })),
      pendingApprovals: done.pending_approvals || [],
    },
  ]);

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
    intent,
    file_id: file?.fileId || null,
    file_type: file?.fileType || null,
    file_name: file?.filename || null,
    display_name: file?.displayName || null,
    preview_url: fileFields?.previewUrl || null,
    download_url: fileFields?.downloadUrl || null,
    rag_sources: done.sources.map((s) => ({
      file_id: s.file_id,
      filename: s.name,
      file_type: "pdf",
      page: s.page,
    })),
    pending_approvals: done.pending_approvals || [],
    debug_flow: { intent, nodes_executed: done.nodes_executed, memory },
  };
}
