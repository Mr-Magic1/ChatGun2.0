import { useCallback, useEffect, useRef, useState } from "react";
import { getPreviewUrl, triggerFileDownload } from "../utils/axios.jsx";
import {
  getFileBadge,
  isImageType,
  isPreviewableType,
} from "../utils/fileHelpers.js";
import AttachedFiles from "./AttachedFiles.jsx";
import DbApprovalCard from "./DbApprovalCard.jsx";
import {
  ArrowDownIcon,
  BranchIcon,
  CheckIcon,
  CopyIcon,
  EditIcon,
  RefreshIcon,
  StopIcon,
  UploadIcon,
} from "./Icons.jsx";
import MarkdownRenderer from "./MarkdownRenderer.jsx";

const STARTER_PROMPTS = [
  {
    category: "General Chat",
    label: "Explain a concept",
    prompt: "Explain how transformers work in simple terms with a small comparison table.",
  },
  {
    category: "Math",
    label: "Calculate accurately",
    prompt: "What is 15 percent of 2500 plus 18% GST?",
  },
  {
    category: "PDF Q&A",
    label: "Analyze a PDF",
    prompt: "Summarize the key points and deadlines from my attached PDF.",
  },
  {
    category: "MongoDB",
    label: "Inspect local database",
    prompt: "List all collections and document counts in my ChatGun MongoDB database.",
  },
  {
    category: "Document",
    label: "Create a PDF / PPTX",
    prompt: "Create a PDF guide on Python basics with examples.",
  },
  {
    category: "Image",
    label: "Generate an image",
    prompt: "Generate an image of a calm mountain lake at golden sunset.",
  },
];

const INTENT_LABELS = {
  chat: "Chat",
  rag: "RAG",
  document: "Document",
  image: "Image",
  calculation: "Math",
  database: "MongoDB",
};

function MessageAttachment({ message, onPreview }) {
  const [imgState, setImgState] = useState("loading"); // "loading" | "loaded" | "error"
  const [retryKey, setRetryKey] = useState(0);

  if (!message.file_id) return null;

  const filename =
    message.file_name || message.display_name || `file.${message.file_type || "bin"}`;
  const displayName = message.display_name || filename;
  const badge = getFileBadge(message.file_type);
  const isImage = isImageType(message.file_type);
  const canPreview = isPreviewableType(message.file_type);
  const fileObj = {
    file_id: message.file_id,
    filename,
    display_name: displayName,
    file_type: message.file_type,
    cloud_url: message.cloud_url,
  };

  if (isImage) {
    const src = `${getPreviewUrl(message.file_id)}${retryKey ? `?r=${retryKey}` : ""}`;
    return (
      <div className="mt-3 space-y-2">
        {imgState === "error" ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
            <span>Image unavailable ({displayName})</span>
            <button
              type="button"
              onClick={() => {
                setImgState("loading");
                setRetryKey((k) => k + 1);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100 cursor-pointer"
            >
              <RefreshIcon className="h-3 w-3" />
              Retry
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onPreview(fileObj)}
            className="relative block min-h-36 min-w-52 overflow-hidden rounded-xl border border-slate-200 bg-slate-100 transition hover:opacity-95 cursor-pointer"
          >
            {imgState === "loading" && (
              <div className="absolute inset-0 animate-pulse bg-gradient-to-r from-slate-100 via-slate-200 to-slate-100" />
            )}
            <img
              key={retryKey}
              src={src}
              alt={displayName}
              onLoad={() => setImgState("loaded")}
              onError={() => setImgState("error")}
              className={`max-h-80 w-auto object-contain transition-opacity duration-200 ${
                imgState === "loaded" ? "opacity-100" : "opacity-0"
              }`}
            />
          </button>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onPreview(fileObj)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-50 cursor-pointer"
          >
            Preview
          </button>
          <button
            type="button"
            onClick={() => triggerFileDownload(message.file_id, filename)}
            className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-slate-800 cursor-pointer"
          >
            Download
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-bold ${badge.classes}`}
        >
          {badge.label}
        </span>
        <span className="truncate text-xs font-medium text-slate-700" title={filename}>
          {displayName}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {canPreview && (
          <button
            type="button"
            onClick={() => onPreview(fileObj)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-100 cursor-pointer"
          >
            Preview
          </button>
        )}
        <button
          type="button"
          onClick={() => triggerFileDownload(message.file_id, filename)}
          className="rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white transition hover:bg-slate-800 cursor-pointer"
        >
          Download
        </button>
      </div>
    </div>
  );
}

function ChatLoadingSkeleton() {
  return (
    <div className="space-y-6 py-4" aria-label="Loading conversation history">
      <div className="flex justify-end">
        <div className="h-10 w-56 animate-pulse rounded-2xl bg-slate-200" />
      </div>
      <div className="flex items-start gap-3">
        <div className="h-7 w-7 shrink-0 animate-pulse rounded-lg bg-slate-200" />
        <div className="flex-1 space-y-2.5 pt-1">
          <div className="h-3.5 w-3/4 animate-pulse rounded bg-slate-200" />
          <div className="h-3.5 w-5/6 animate-pulse rounded bg-slate-200" />
          <div className="h-3.5 w-2/5 animate-pulse rounded bg-slate-200" />
        </div>
      </div>
      <div className="flex justify-end">
        <div className="h-10 w-44 animate-pulse rounded-2xl bg-slate-200" />
      </div>
      <div className="flex items-start gap-3">
        <div className="h-7 w-7 shrink-0 animate-pulse rounded-lg bg-slate-200" />
        <div className="flex-1 space-y-2.5 pt-1">
          <div className="h-3.5 w-2/3 animate-pulse rounded bg-slate-200" />
          <div className="h-24 w-full animate-pulse rounded-xl bg-slate-200/80" />
        </div>
      </div>
    </div>
  );
}

function ActionButton({ onClick, title, label, disabled = false, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-800 disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100 cursor-pointer"
    >
      {children}
      {label && <span>{label}</span>}
    </button>
  );
}

function CopyMessageButton({ text }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text || "");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <ActionButton onClick={handleCopy} title="Copy message" label={copied ? "Copied" : undefined}>
      {copied ? (
        <CheckIcon className="h-3.5 w-3.5 text-emerald-600" />
      ) : (
        <CopyIcon className="h-3.5 w-3.5" />
      )}
    </ActionButton>
  );
}

export default function ChatArea({
  threadTitle,
  memoryCount,
  loadingThread,
  messages,
  sending,
  uploading,
  onSend,
  onStop,
  onRegenerate,
  onEditResend,
  onForkMessage,
  onUploadFile,
  onPreviewFile,
  attachedFiles,
  onDetachFile,
  onOpenLibrary,
  onApproveDbWrite,
  onRejectDbWrite,
  onRollbackDbWrite,
  dryRun = false,
  onToggleDryRun,
}) {
  const [input, setInput] = useState("");
  const [editingMsgId, setEditingMsgId] = useState(null);
  const [editDraft, setEditDraft] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [dropError, setDropError] = useState("");
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);

  const scrollContainerRef = useRef(null);
  const endRef = useRef(null);
  const fileInputRef = useRef(null);
  const textareaRef = useRef(null);
  const isNearBottomRef = useRef(true);
  const dragDepthRef = useRef(0);

  const scrollToBottom = useCallback((behavior = "auto") => {
    const el = scrollContainerRef.current;
    if (!el) return;
    if (behavior === "smooth") {
      endRef.current?.scrollIntoView({ behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    isNearBottomRef.current = true;
    setShowJumpToLatest(false);
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 100;
    isNearBottomRef.current = nearBottom;
    setShowJumpToLatest(!nearBottom && messages.length > 0);
  }, [messages.length]);

  useEffect(() => {
    if (isNearBottomRef.current) {
      scrollToBottom("auto");
    }
  }, [messages, sending, scrollToBottom]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [input]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || sending || loadingThread || uploading) return;
    setInput("");
    isNearBottomRef.current = true;
    await onSend(trimmed);
  };

  const handleFilePicked = async (file) => {
    setDropError("");
    if (!file) return;
    const isPdf =
      file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    if (!isPdf) {
      setDropError(`Only PDF files are supported right now ("${file.name}" skipped).`);
      return;
    }
    await onUploadFile(file);
  };

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || uploading || sending) return;
    await handleFilePicked(file);
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  const handleDragEnter = (e) => {
    e.preventDefault();
    if (!e.dataTransfer?.types?.includes("Files")) return;
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e) => {
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setIsDragging(false);
  };

  const handleDrop = async (e) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);
    if (uploading || sending || loadingThread) return;
    const file = e.dataTransfer?.files?.[0];
    await handleFilePicked(file);
  };

  const startEdit = (msg) => {
    setEditingMsgId(msg.id);
    setEditDraft(msg.content);
  };

  const submitEdit = async (e, msgId) => {
    e.preventDefault();
    const trimmed = editDraft.trim();
    if (!trimmed || sending || !onEditResend) return;
    setEditingMsgId(null);
    isNearBottomRef.current = true;
    await onEditResend(msgId, trimmed);
  };

  return (
    <div
      className="relative flex h-full flex-col bg-slate-50 dark:bg-slate-950"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drag-and-drop overlay */}
      {isDragging && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-slate-900/30 p-6 backdrop-blur-[2px] dark:bg-slate-950/60">
          <div className="flex flex-col items-center rounded-2xl border-2 border-dashed border-slate-700 bg-white/95 px-10 py-8 text-center shadow-xl dark:border-slate-500 dark:bg-slate-900/95">
            <div className="mb-2 flex h-11 w-11 items-center justify-center rounded-full bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900">
              <UploadIcon className="h-5 w-5" />
            </div>
            <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Drop your PDF to index for RAG
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Currently accepts PDF files (more formats arrive in Phase 3)
            </p>
          </div>
        </div>
      )}

      {/* Thread Subheader */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white/90 px-4 py-2 dark:border-slate-800 dark:bg-slate-900/80 sm:px-6">
        <p className="truncate text-xs font-medium text-slate-600 dark:text-slate-300">
          {threadTitle || "New Chat"}
        </p>
        <span className="shrink-0 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
          {memoryCount > 0
            ? `Thread memory: ${memoryCount} msg${memoryCount === 1 ? "" : "s"}`
            : "New thread"}
        </span>
      </div>

      {/* Messages */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="relative flex-1 overflow-y-auto px-4 py-6 sm:px-6"
      >
        <div className="mx-auto max-w-3xl">
          {loadingThread ? (
            <ChatLoadingSkeleton />
          ) : messages.length === 0 ? (
            <div className="flex min-h-[55vh] flex-col items-center justify-center text-center">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-900 text-lg font-bold text-white shadow-xs dark:bg-slate-100 dark:text-slate-900">
                C
              </div>
              <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                What can I help you with?
              </h2>
              <p className="mt-1.5 max-w-lg text-sm text-slate-500 dark:text-slate-400">
                Chat with rich Markdown &amp; code, solve math, query PDFs, inspect local MongoDB (with HITL approval for writes), create PDF/DOCX/PPTX files, or generate images.
              </p>

              <div className="mt-6 grid w-full max-w-2xl grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => onSend(item.prompt)}
                    disabled={sending}
                    className="rounded-xl border border-slate-200 bg-white p-3.5 text-left transition hover:border-slate-300 hover:shadow-2xs disabled:opacity-50 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700 cursor-pointer"
                  >
                    <span className="inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                      {item.category}
                    </span>
                    <p className="mt-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {item.label}
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-500 dark:text-slate-400">
                      {item.prompt}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              {messages.map((msg) => {
                const isUser = msg.role === "user";
                const isEditing = editingMsgId === msg.id;

                if (isUser) {
                  return (
                    <div key={msg.id} className="group flex flex-col items-end">
                      {isEditing ? (
                        <form
                          onSubmit={(e) => submitEdit(e, msg.id)}
                          className="w-full max-w-[85%] rounded-2xl border border-slate-300 bg-white p-3 shadow-xs sm:max-w-[78%]"
                        >
                          <textarea
                            rows={2}
                            value={editDraft}
                            onChange={(e) => setEditDraft(e.target.value)}
                            autoFocus
                            className="w-full resize-y rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-slate-400 focus:bg-white focus:outline-none"
                          />
                          <div className="mt-2 flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingMsgId(null)}
                              className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={!editDraft.trim() || sending}
                              className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
                            >
                              Save &amp; Resend
                            </button>
                          </div>
                        </form>
                      ) : (
                        <>
                          <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-slate-900 px-4 py-2.5 text-sm leading-relaxed text-white dark:bg-slate-100 dark:text-slate-900 sm:max-w-[78%]">
                            {msg.content}
                          </div>
                          <div className="mt-1 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                            <CopyMessageButton text={msg.content} />
                            {onEditResend && (
                              <ActionButton
                                onClick={() => startEdit(msg)}
                                disabled={sending}
                                title="Edit & resend"
                              >
                                <EditIcon className="h-3.5 w-3.5" />
                              </ActionButton>
                            )}
                            <ActionButton
                              onClick={() => onForkMessage?.(msg.id)}
                              disabled={!onForkMessage}
                              title={
                                onForkMessage
                                  ? "Fork from here"
                                  : "Fork conversation (arrives in Phase 4)"
                              }
                            >
                              <BranchIcon className="h-3.5 w-3.5" />
                            </ActionButton>
                          </div>
                        </>
                      )}
                    </div>
                  );
                }

                return (
                  <article key={msg.id} className="group flex items-start gap-3">
                    <div
                      className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${
                        msg.isError
                          ? "bg-rose-600 text-white"
                          : "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                      }`}
                    >
                      C
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                          ChatGun
                        </span>
                        {msg.intent && (
                          <span className="rounded-md bg-slate-200/70 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                            {INTENT_LABELS[msg.intent] || msg.intent}
                          </span>
                        )}
                        {msg.isStopped && (
                          <span className="rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                            Stopped
                          </span>
                        )}
                      </div>

                      <div
                        className={`min-w-0 break-words ${
                          msg.isError
                            ? "rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-800 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-200"
                            : ""
                        }`}
                      >
                        {msg.isStreaming && !msg.content ? (
                          <span className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400">
                            <span className="h-2 w-2 animate-pulse rounded-full bg-slate-400" />
                            {msg.streamStatus || "Thinking..."}
                          </span>
                        ) : msg.isError ? (
                          <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
                        ) : (
                          <>
                            <MarkdownRenderer content={msg.content} />
                            {msg.isStreaming && (
                              <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-slate-400 align-middle" />
                            )}
                          </>
                        )}
                      </div>

                      <MessageAttachment message={msg} onPreview={onPreviewFile} />

                      {msg.pending_approvals?.length > 0 && (
                        <div className="space-y-2">
                          {msg.pending_approvals.map((approval) => (
                            <DbApprovalCard
                              key={approval.approval_id}
                              approval={approval}
                              onApprove={onApproveDbWrite}
                              onReject={onRejectDbWrite}
                              onRollback={onRollbackDbWrite}
                            />
                          ))}
                        </div>
                      )}

                      {msg.rag_sources?.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-slate-200/70 pt-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                            Sources:
                          </span>
                          {msg.rag_sources.map((src) => (
                            <span
                              key={`${src.file_id}-${src.page ?? "all"}`}
                              className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600"
                            >
                              {src.filename}
                              {src.page ? `, p. ${src.page}` : ""}
                            </span>
                          ))}
                        </div>
                      )}

                      {!msg.isStreaming && (
                        <div className="mt-1.5 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                          <CopyMessageButton text={msg.content} />
                          {onRegenerate && (
                            <ActionButton
                              onClick={() => onRegenerate(msg.id)}
                              disabled={sending}
                              title="Regenerate response"
                            >
                              <RefreshIcon className="h-3.5 w-3.5" />
                            </ActionButton>
                          )}
                          <ActionButton
                            onClick={() => onForkMessage?.(msg.id)}
                            disabled={!onForkMessage}
                            title={
                              onForkMessage
                                ? "Fork from here"
                                : "Fork conversation (arrives in Phase 4)"
                            }
                          >
                            <BranchIcon className="h-3.5 w-3.5" />
                          </ActionButton>
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
              <div ref={endRef} />
            </div>
          )}
        </div>
      </div>

      {/* Floating Jump to Latest */}
      {showJumpToLatest && (
        <div className="pointer-events-none absolute bottom-32 left-1/2 z-20 -translate-x-1/2">
          <button
            type="button"
            onClick={() => scrollToBottom("smooth")}
            className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-md transition hover:bg-slate-50 cursor-pointer"
          >
            <ArrowDownIcon className="h-3.5 w-3.5" />
            Jump to latest
          </button>
        </div>
      )}

      {/* Composer */}
      <div className="border-t border-slate-200 bg-white px-4 py-3 dark:border-slate-800 dark:bg-slate-900 sm:px-6">
        {dropError && (
          <div className="mx-auto mb-2 flex max-w-3xl items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300">
            <span>{dropError}</span>
            <button
              type="button"
              onClick={() => setDropError("")}
              className="font-semibold hover:underline cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        <AttachedFiles
          files={attachedFiles}
          disabled={sending || uploading || loadingThread}
          onDetach={onDetachFile}
          onOpenLibrary={onOpenLibrary}
        />

        <form onSubmit={handleSubmit} className="mx-auto max-w-3xl">
          <div className="flex items-end gap-2">
            <input
              ref={fileInputRef}
              type="file"
              onChange={handleFileChange}
              accept=".pdf,application/pdf"
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={sending || loadingThread || uploading}
              title="Upload or drag & drop a PDF"
              aria-label="Upload PDF"
              className="inline-flex h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
            >
              <UploadIcon />
              <span className="hidden sm:inline">{uploading ? "Indexing..." : "PDF"}</span>
            </button>

            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                uploading
                  ? "Uploading & indexing PDF for RAG..."
                  : "Message ChatGun, drop a PDF, or ask about local MongoDB..."
              }
              disabled={sending || loadingThread || uploading}
              className="max-h-[200px] min-h-[44px] flex-1 resize-none overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:bg-white focus:outline-none disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-slate-500 dark:focus:bg-slate-800"
            />

            {sending ? (
              <button
                type="button"
                onClick={onStop}
                title="Stop generating"
                className="inline-flex h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl bg-rose-600 px-4 text-sm font-medium text-white transition hover:bg-rose-700 cursor-pointer"
              >
                <StopIcon className="h-3.5 w-3.5" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim() || loadingThread || uploading}
                className="inline-flex h-[44px] shrink-0 items-center justify-center rounded-xl bg-slate-900 px-4 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 cursor-pointer"
              >
                Send
              </button>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400 dark:text-slate-500">
            <span>Enter to send · Shift+Enter for new line · Drag &amp; drop PDF anywhere in chat</span>
            {onToggleDryRun && (
              <button
                type="button"
                onClick={onToggleDryRun}
                aria-pressed={dryRun}
                className={`rounded-full border px-2 py-0.5 font-semibold transition cursor-pointer ${
                  dryRun
                    ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300"
                    : "border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400"
                }`}
              >
                {dryRun ? "Dry-Run: ON (simulate only)" : "Dry-Run: OFF"}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
