export function escapeRegex(value) {
  return String(value || "")
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function sendError(res, label, err, fallbackMessage, status = 500) {
  console.error(`${label}:`, err.response?.data || err.message);
  return res.status(status).json({
    success: false,
    message: fallbackMessage,
    error: err.message,
  });
}

export function formatFileRecord(doc) {
  return {
    file_id: doc.fileId,
    thread_id: doc.threadId,
    filename: doc.filename,
    display_name: doc.displayName || doc.filename,
    file_type: doc.fileType,
    mime_type: doc.mimeType,
    file_size: doc.fileSize,
    source: doc.source || "generated",
    rag_indexed: Boolean(doc.ragIndexed),
    rag_chunks: doc.ragChunks || 0,
    storage_provider: doc.storageProvider,
    cloud_url: doc.cloudUrl,
    download_url: `/api/files/${doc.fileId}/download`,
    preview_url: `/api/files/${doc.fileId}/preview`,
    created_at: doc.createdAt,
  };
}

export function formatThread(doc) {
  return {
    thread_id: doc.threadId,
    title: doc.title,
    last_message: doc.lastMessage || "",
    last_intent: doc.lastIntent || null,
    message_count: doc.messageCount || 0,
    is_archived: Boolean(doc.isArchived),
    created_at: doc.createdAt,
    updated_at: doc.updatedAt,
  };
}

export function formatMessage(doc) {
  return {
    message_id: doc.messageId,
    thread_id: doc.threadId,
    role: doc.role,
    content: doc.content,
    intent: doc.intent,
    file_id: doc.fileId,
    file_type: doc.fileType,
    file_name: doc.fileName,
    display_name: doc.displayName,
    cloud_url: doc.cloudUrl,
    preview_url: doc.previewUrl,
    download_url: doc.downloadUrl,
    rag_sources: (doc.ragSources || []).map((s) => ({
      file_id: s.fileId,
      filename: s.filename,
      file_type: s.fileType,
    })),
    created_at: doc.createdAt,
  };
}
