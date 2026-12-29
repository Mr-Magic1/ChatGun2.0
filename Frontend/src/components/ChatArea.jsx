import { useCallback, useEffect, useRef, useState } from "react";
import { getPreviewUrl, triggerFileDownload } from "../utils/axios.jsx";
import {
  formatFileSize,
  getFileBadge,
  isImageType,
  isPreviewableType,
  isSupportedRagFile,
  RAG_ACCEPT_ATTR,
} from "../utils/fileHelpers.js";
import AttachedFiles from "./AttachedFiles.jsx";
import DataBlockCard from "./DataBlockCard.jsx";
import DbApprovalCard from "./DbApprovalCard.jsx";
import {
  ArrowDownIcon,
  BrainIcon,
  BranchIcon,
  CheckIcon,
  CopyIcon,
  EditIcon,
  EyeOffIcon,
  RefreshIcon,
  SparklesIcon,
  StopIcon,
  TrashIcon,
  UploadIcon,
} from "./Icons.jsx";
import MarkdownRenderer from "./MarkdownRenderer.jsx";
import PlanProgressCard from "./PlanProgressCard.jsx";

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
  sql: "SQL",
  memory: "Memory",
  plan: "Plan",
};

function MemoriesUsedPill({ memories, onOpenMemory }) {
  const [expanded, setExpanded] = useState(false);
  if (!memories?.length) return null;

  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
        className="inline-flex items-center gap-1.5 rounded-full border border-violet-200 bg-violet-50/70 px-2.5 py-0.5 text-[11px] font-medium text-violet-700 transition hover:bg-violet-100 dark:border-violet-500/30 dark:bg-violet-500/10 dark:text-violet-300 dark:hover:bg-violet-500/20 cursor-pointer"
      >
        <BrainIcon className="h-3 w-3" />
        <span>
          Used {memories.length} memor{memories.length === 1 ? "y" : "ies"}
        </span>
      </button>

      {expanded && (
        <div className="mt-1.5 space-y-1.5 rounded-xl border border-violet-200/80 bg-white p-2.5 text-xs shadow-2xs dark:border-violet-500/30 dark:bg-slate-900">
          {memories.map((mem) => (
            <button
              key={mem.memory_id}
              type="button"
              onClick={() => onOpenMemory?.(mem.memory_id)}
              className="flex w-full items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-violet-50 dark:hover:bg-violet-500/10 cursor-pointer"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1">
                  <span className="rounded bg-violet-100 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-violet-700 dark:bg-violet-500/20 dark:text-violet-300">
                    {mem.type || "semantic"}
                  </span>
                  {mem.scope && mem.scope !== "global" && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[9px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {mem.scope}
                    </span>
                  )}
                  {mem.pinned && (
                    <span className="text-[9px] font-semibold text-slate-500 dark:text-slate-400">
                      · pinned
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-slate-700 dark:text-slate-200">
                  {mem.content}
                </p>
              </div>
              {onOpenMemory && (
                <span className="shrink-0 text-[10px] font-medium text-violet-600 dark:text-violet-300">
                  Edit
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ForgetCandidatesCard({ candidates, onDeleteMemory }) {
  const [deletedIds, setDeletedIds] = useState([]);
  const [busyId, setBusyId] = useState(null);
  if (!candidates?.length) return null;

  const handleConfirm = async (mem) => {
    if (!onDeleteMemory || busyId) return;
    setBusyId(mem.memory_id);
    try {
      await onDeleteMemory(mem);
      setDeletedIds((prev) => [...prev, mem.memory_id]);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mt-2.5 space-y-1.5 rounded-xl border border-amber-200 bg-amber-50/50 p-3 dark:border-amber-500/30 dark:bg-amber-500/10">
      <p className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
        Confirm which memor{candidates.length === 1 ? "y" : "ies"} to forget:
      </p>
      {candidates.map((mem) => {
        const isDeleted = deletedIds.includes(mem.memory_id);
        return (
          <div
            key={mem.memory_id}
            className="flex items-start justify-between gap-2 rounded-lg border border-amber-200/80 bg-white px-2.5 py-2 dark:border-amber-500/30 dark:bg-slate-900"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1 text-[10px] text-slate-500 dark:text-slate-400">
                <span className="font-semibold uppercase">{mem.type}</span>
                <span>·</span>
                <span className="font-mono">{mem.scope}</span>
                {mem.sensitivity === "local_only" && (
                  <span className="rounded bg-amber-100 px-1 font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                    local_only
                  </span>
                )}
              </div>
              <p className={`mt-0.5 text-xs ${isDeleted ? "line-through text-slate-400" : "text-slate-800 dark:text-slate-100"}`}>
                {mem.content}
              </p>
            </div>
            {isDeleted ? (
              <span className="shrink-0 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                Deleted
              </span>
            ) : (
              <button
                type="button"
                disabled={busyId === mem.memory_id}
                onClick={() => handleConfirm(mem)}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300 cursor-pointer"
              >
                <TrashIcon className="h-2.5 w-2.5" />
                {busyId === mem.memory_id ? "..." : "Delete"}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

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
  onSavePlaybook,
  onUploadFile,
  onUploadFiles,
  uploadQueue = [],
  onRetryUpload,
  onClearUploadQueue,
  onPreviewFile,
  attachedFiles,
  onDetachFile,
  onOpenLibrary,
  onApproveDbWrite,
  onRejectDbWrite,
  onRollbackDbWrite,
  dryRun = false,
  onToggleDryRun,
  incognito = false,
  onToggleIncognito,
  localOnly = false,
  llmStatus = null,
  onToggleLocalOnly,
  onOpenMemory,
  onDeleteMemory,
  onCitationClick,
  onResumePlan,
  onPinWidget,
  onConvertBlockToDoc,
  highlightedMessageId = null,
  branches = [],
  activeThreadId = "",
  onSwitchBranch,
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
    if (isNearBottomRef.current && !highlightedMessageId) {
      scrollToBottom("auto");
    }
  }, [messages, sending, scrollToBottom, highlightedMessageId]);

  useEffect(() => {
    if (!highlightedMessageId) return;
    const el = scrollContainerRef.current?.querySelector(`[data-message-id="${highlightedMessageId}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlightedMessageId, messages.length]);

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

  const handleFilesPicked = async (fileList) => {
    setDropError("");
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    const valid = incoming.filter(isSupportedRagFile);
    const skipped = incoming.filter((f) => !isSupportedRagFile(f));
    if (skipped.length) {
      setDropError(
        `Skipped unsupported file(s): ${skipped.map((f) => f.name).join(", ")}. Supported: PDF, DOCX, PPTX, MD, TXT, code, CSV, Excel.`
      );
    }
    if (!valid.length) return;
    if (onUploadFiles) await onUploadFiles(valid);
    else if (onUploadFile) {
      for (const f of valid) await onUploadFile(f);
    }
  };

  const handleFileChange = async (e) => {
    const picked = e.target.files;
    const list = picked ? Array.from(picked) : [];
    e.target.value = "";
    if (!list.length || sending) return;
    await handleFilesPicked(list);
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
    if (sending || loadingThread) return;
    await handleFilesPicked(e.dataTransfer?.files);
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
              Drop files to index for Hybrid RAG
            </p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              PDF, DOCX, PPTX, MD, TXT, code files, CSV &amp; Excel (multi-file supported)
            </p>
          </div>
        </div>
      )}

      {/* Thread Subheader */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white/90 px-4 py-2 dark:border-slate-800 dark:bg-slate-900/80 sm:px-6">
        <div className="flex min-w-0 items-center gap-2">
          <p className="truncate text-xs font-medium text-slate-600 dark:text-slate-300">
            {threadTitle || "New Chat"}
          </p>
          {branches.length > 1 && onSwitchBranch && (
            <div className="inline-flex shrink-0 items-center gap-1 rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 text-[10px] font-semibold text-violet-700 dark:border-violet-500/40 dark:bg-violet-500/15 dark:text-violet-300">
              <BranchIcon className="h-2.5 w-2.5" />
              <select
                value={activeThreadId}
                onChange={(e) => onSwitchBranch(e.target.value)}
                aria-label="Switch conversation branch"
                className="bg-transparent text-[10px] font-semibold focus:outline-none cursor-pointer"
              >
                {branches.map((b, idx) => (
                  <option
                    key={b.thread_id}
                    value={b.thread_id}
                    className="text-slate-900"
                  >
                    {b.branch_label || `Branch ${idx + 1}`} ({idx + 1}/{branches.length})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {onToggleIncognito && (
            <button
              type="button"
              onClick={onToggleIncognito}
              aria-pressed={incognito}
              title={
                incognito
                  ? "Incognito ON: this chat neither reads nor saves Long-Term Memories"
                  : "Enable Incognito (No Memory) for this chat"
              }
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                incognito
                  ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300"
                  : "border-slate-200 bg-slate-50 text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              <EyeOffIcon className="h-3 w-3" />
              <span>{incognito ? "Incognito" : "Memory"}</span>
            </button>
          )}
          <span className="shrink-0 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
            {memoryCount > 0
              ? `Thread memory: ${memoryCount} msg${memoryCount === 1 ? "" : "s"}`
              : "New thread"}
          </span>
        </div>
      </div>

      {localOnly && (
        <div className="flex items-center justify-center gap-1.5 border-b border-emerald-200/80 bg-emerald-50/70 px-4 py-1 text-[11px] font-medium text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
          <span>🔒 Local-Only Privacy Shield ON — routed strictly to local {llmStatus?.default_local_provider === "lmstudio" ? "LM Studio" : "Ollama"} (fails closed if offline; zero cloud calls).</span>
        </div>
      )}

      {incognito && (
        <div className="flex items-center justify-center gap-1.5 border-b border-amber-200/80 bg-amber-50/70 px-4 py-1 text-[11px] font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
          <EyeOffIcon className="h-3 w-3" />
          <span>Incognito (No Memory) mode — Long-Term Memories are neither read nor saved in this chat.</span>
        </div>
      )}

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
                  <article
                    key={msg.id}
                    data-message-id={msg.id}
                    className={`group flex items-start gap-3 rounded-xl transition ${
                      highlightedMessageId === msg.id
                        ? "bg-amber-50/70 p-2 ring-2 ring-amber-300 dark:bg-amber-500/10 dark:ring-amber-500/40"
                        : ""
                    }`}
                  >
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

                      <PlanProgressCard
                        steps={msg.plan_steps}
                        paused={Boolean(msg.plan_paused)}
                        busy={sending}
                        onResume={onResumePlan ? () => onResumePlan(msg.id) : undefined}
                      />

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
                            <MarkdownRenderer
                              content={msg.content}
                              ragSources={msg.rag_sources}
                              onCitationClick={onCitationClick}
                            />
                            {msg.isStreaming && (
                              <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-slate-400 align-middle" />
                            )}
                          </>
                        )}
                      </div>

                      <MessageAttachment message={msg} onPreview={onPreviewFile} />

                      {msg.data_blocks?.length > 0 && (
                        <div className="space-y-2">
                          {msg.data_blocks.map((block, bIdx) => (
                            <DataBlockCard
                              key={block.id || bIdx}
                              block={block}
                              onPin={onPinWidget}
                              onConvertToDoc={onConvertBlockToDoc}
                            />
                          ))}
                        </div>
                      )}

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

                      {msg.memory_saved && (
                        <button
                          type="button"
                          onClick={() => onOpenMemory?.(msg.memory_saved.memory_id)}
                          className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700 transition hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300 cursor-pointer"
                        >
                          <SparklesIcon className="h-3 w-3" />
                          <span>Saved memory: {msg.memory_saved.content.slice(0, 60)}</span>
                        </button>
                      )}

                      <ForgetCandidatesCard
                        candidates={msg.forget_candidates}
                        onDeleteMemory={onDeleteMemory}
                      />

                      <MemoriesUsedPill
                        memories={msg.memories_used}
                        onOpenMemory={onOpenMemory}
                      />

                      {msg.rag_sources?.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-slate-200/70 pt-2 dark:border-slate-800">
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                            Sources:
                          </span>
                          {msg.rag_sources.map((src, sIdx) => {
                            const label =
                              src.line_start != null && src.line_end != null
                                ? `${src.filename}, lines ${src.line_start}-${src.line_end}`
                                : `${src.filename}${src.page ? `, p. ${src.page}` : ""}`;
                            return (
                              <button
                                key={`${src.file_id}-${src.page ?? "all"}-${src.line_start ?? sIdx}`}
                                type="button"
                                onClick={() => onCitationClick?.(src)}
                                title={
                                  src.rrf_score != null
                                    ? `RRF: ${src.rrf_score} · matched by ${(src.matched_by || []).join("+") || "vector"}`
                                    : "Click to view cited source"
                                }
                                className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-sky-700 transition hover:border-sky-300 hover:bg-sky-50 dark:border-slate-700 dark:bg-slate-900 dark:text-sky-300 dark:hover:border-sky-500/40 dark:hover:bg-sky-500/15 cursor-pointer"
                              >
                                {label}
                              </button>
                            );
                          })}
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
                          {onSavePlaybook && msg.plan_steps?.length > 0 && (
                            <button
                              type="button"
                              onClick={() => onSavePlaybook(msg)}
                              className="ml-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                            >
                              Save as Playbook
                            </button>
                          )}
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

        {uploadQueue.length > 0 && (
          <div className="mx-auto mb-2 max-w-3xl space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/80 p-2.5 dark:border-slate-700 dark:bg-slate-800/60">
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-600 dark:text-slate-300">
              <span>Upload queue ({uploadQueue.length})</span>
              {onClearUploadQueue && (
                <button
                  type="button"
                  onClick={onClearUploadQueue}
                  className="text-[10px] font-medium text-slate-500 hover:underline cursor-pointer"
                >
                  Clear finished
                </button>
              )}
            </div>
            {uploadQueue.map((item) => (
              <div key={item.id} className="space-y-1 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium text-slate-800 dark:text-slate-100">
                    {item.name}
                    <span className="ml-1.5 font-normal text-slate-400">
                      {formatFileSize(item.size)}
                    </span>
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      className={`font-semibold ${
                        item.status === "error"
                          ? "text-rose-600 dark:text-rose-400"
                          : item.status === "done" || item.status === "reused"
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-sky-700 dark:text-sky-300"
                      }`}
                    >
                      {item.status === "queued" && "Queued"}
                      {item.status === "uploading" && `Uploading ${item.progress}%`}
                      {item.status === "indexing" && "Indexing..."}
                      {item.status === "done" && `Indexed (${item.chunks || 0})`}
                      {item.status === "reused" && "Duplicate reused"}
                      {item.status === "error" && (item.error || "Failed")}
                    </span>
                    {item.status === "error" && onRetryUpload && (
                      <button
                        type="button"
                        onClick={() => onRetryUpload(item.id)}
                        className="rounded border border-rose-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-rose-700 hover:bg-rose-50 cursor-pointer"
                      >
                        Retry
                      </button>
                    )}
                  </div>
                </div>
                {(item.status === "uploading" || item.status === "indexing") && (
                  <div className="h-1 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                    <div
                      className={`h-full rounded-full transition-all ${
                        item.status === "indexing" ? "w-full animate-pulse bg-sky-500" : "bg-slate-900 dark:bg-slate-100"
                      }`}
                      style={item.status === "uploading" ? { width: `${item.progress}%` } : undefined}
                    />
                  </div>
                )}
              </div>
            ))}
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
              multiple
              onChange={handleFileChange}
              accept={RAG_ACCEPT_ATTR}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={sending || loadingThread}
              title="Upload PDF, DOCX, PPTX, MD, TXT, code, CSV, or Excel files"
              aria-label="Upload files"
              className="inline-flex h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
            >
              <UploadIcon />
              <span className="hidden sm:inline">{uploading ? "Indexing..." : "Upload"}</span>
            </button>

            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                uploading
                  ? "Uploading & indexing file(s) for Hybrid RAG..."
                  : "Message ChatGun, drop docs/code/CSV, or ask about MongoDB..."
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
            <span>Enter to send · Shift+Enter for new line · Drag &amp; drop docs, code, CSV or Excel</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {onToggleLocalOnly && (() => {
                const defaultLocal = llmStatus?.default_local_provider || "ollama";
                const localHealth = llmStatus?.local_providers?.[defaultLocal];
                const localLabel = defaultLocal === "lmstudio" ? "LM Studio" : "Ollama";
                const cloudName = { gemini: "Gemini", openai: "OpenAI", anthropic: "Anthropic" }[llmStatus?.default_provider || "gemini"] || "Gemini";
                const offline = localOnly && localHealth && !localHealth.ok;
                return (
                  <button
                    type="button"
                    onClick={onToggleLocalOnly}
                    aria-pressed={localOnly}
                    title={
                      localOnly
                        ? offline
                          ? `Local ${localLabel} is offline — requests will fail closed (no cloud fallback).`
                          : `Hard local-only mode: data stays on this device via ${localLabel}.`
                        : `Currently using ${cloudName}. Click to lock this chat to local ${localLabel}.`
                    }
                    className={`rounded-full border px-2 py-0.5 font-semibold transition cursor-pointer ${
                      localOnly
                        ? offline
                          ? "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300"
                          : "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300"
                        : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {localOnly
                      ? `🔒 Local ${localLabel}${offline ? " (Offline)" : " — data stays on device"}`
                      : `☁ ${cloudName}`}
                  </button>
                );
              })()}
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
          </div>
        </form>
      </div>
    </div>
  );
}
