export function escapeRegex(value) {
  return String(value || "")
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function formatFileRecord(doc) {
  return {
    file_id: doc.fileId,
    thread_id: doc.threadId || null,
    filename: doc.filename,
    display_name: doc.displayName || doc.filename,
    file_type: doc.fileType,
    mime_type: doc.mimeType,
    file_size: doc.fileSize,
    source: doc.source || "generated",
    rag_indexed: doc.ragChunks > 0 || (doc.ragTables?.length || 0) > 0,
    rag_chunks: doc.ragChunks || 0,
    rag_tables: doc.ragTables || [],
    index_status: doc.indexStatus || (doc.ragChunks > 0 ? "indexed" : "none"),
    index_error: doc.indexError || "",
    lineage: doc.lineage
      ? {
          thread_id: doc.lineage.threadId || doc.threadId || "",
          message_id: doc.lineage.messageId || "",
          prompt_summary: doc.lineage.promptSummary || "",
          db_profile_id: doc.lineage.dbProfileId || "",
          queries_used: doc.lineage.queriesUsed || [],
          rag_sources_used: doc.lineage.ragSourcesUsed || [],
          memories_used: doc.lineage.memoriesUsed || [],
          generated_at: doc.lineage.generatedAt || doc.createdAt || null,
        }
      : null,
    download_url: `/api/files/${doc.fileId}/download`,
    preview_url: `/api/files/${doc.fileId}/preview`,
    created_at: doc.createdAt,
  };
}

export function formatThread(doc) {
  return {
    thread_id: doc.threadId,
    title: doc.title,
    db_profile_id: doc.dbProfileId || "local",
    incognito: Boolean(doc.incognito),
    local_only: Boolean(doc.localOnly),
    llm_provider: doc.llmProvider || "",
    parent_thread_id: doc.parentThreadId || null,
    fork_from_message_id: doc.forkFromMessageId || null,
    branch_group_id: doc.branchGroupId || null,
    branch_label: doc.branchLabel || "",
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
    parent_message_id: doc.parentMessageId || null,
    branch_id: doc.branchId || "main",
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
      page: s.page,
      char_start: s.charStart ?? null,
      char_end: s.charEnd ?? null,
      line_start: s.lineStart ?? null,
      line_end: s.lineEnd ?? null,
      excerpt: s.excerpt || "",
      vector_score: s.vectorScore ?? null,
      bm25_score: s.bm25Score ?? null,
      rrf_score: s.rrfScore ?? null,
      rerank_score: s.rerankScore ?? null,
      matched_by: s.matchedBy || [],
    })),
    pending_approvals: doc.pendingApprovals || [],
    plan_steps: doc.planSteps || [],
    plan_paused: Boolean(doc.planPaused),
    data_blocks: doc.dataBlocks || [],
    memories_used: (doc.memoriesUsed || []).map((m) => ({
      memory_id: m.memoryId,
      type: m.type,
      content: m.content,
      scope: m.scope,
      sensitivity: m.sensitivity,
      pinned: Boolean(m.pinned),
    })),
    created_at: doc.createdAt,
  };
}
