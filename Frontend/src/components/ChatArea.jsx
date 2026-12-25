import { useEffect, useRef, useState } from "react";
import { getPreviewUrl, triggerFileDownload } from "../utils/axios.jsx";
import {
  getFileBadge,
  isImageType,
  isPreviewableType,
} from "../utils/fileHelpers.js";
import AttachedFiles from "./AttachedFiles.jsx";
import DbApprovalCard from "./DbApprovalCard.jsx";
import { UploadIcon } from "./Icons.jsx";

const STARTER_PROMPTS = [
  {
    label: "Ask a question",
    prompt: "Explain how transformers work in simple terms.",
  },
  {
    label: "Calculate math",
    prompt: "What is 15 percent of 2500?",
  },
  {
    label: "Create a PDF",
    prompt: "Create a PDF guide on Python basics with examples.",
  },
  {
    label: "Generate an image",
    prompt: "Generate an image of a calm mountain lake at golden sunset.",
  },
];

function renderFormattedText(text) {
  const lines = (text || "").split("\n");
  return lines.map((line, index) => {
    const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    const rendered = parts.map((part, i) => {
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        return <strong key={i}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
        return (
          <code
            key={i}
            className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em] text-slate-800"
          >
            {part.slice(1, -1)}
          </code>
        );
      }
      return part;
    });

    return (
      <span key={index}>
        {rendered}
        {index < lines.length - 1 && <br />}
      </span>
    );
  });
}

function MessageAttachment({ message, onPreview }) {
  const [imgFailed, setImgFailed] = useState(false);
  if (!message.file_id) return null;

  const filename = message.file_name || message.display_name || `file.${message.file_type || "bin"}`;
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
    if (imgFailed) {
      return (
        <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">
          Image unavailable ({displayName})
        </div>
      );
    }
    return (
      <div className="mt-3 space-y-2">
        <button
          type="button"
          onClick={() => onPreview(fileObj)}
          className="block overflow-hidden rounded-xl border border-slate-200 bg-slate-50 transition hover:opacity-95 cursor-pointer"
        >
          <img
            src={getPreviewUrl(message.file_id)}
            alt={displayName}
            onError={() => setImgFailed(true)}
            className="max-h-72 w-auto object-contain"
          />
        </button>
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

export default function ChatArea({
  threadTitle,
  memoryCount,
  loadingThread,
  messages,
  sending,
  uploading,
  onSend,
  onUploadFile,
  onPreviewFile,
  attachedFiles,
  onDetachFile,
  onOpenLibrary,
  onApproveDbWrite,
  onRejectDbWrite,
}) {
  const [input, setInput] = useState("");
  const endRef = useRef(null);
  const fileInputRef = useRef(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || sending || loadingThread || uploading) return;
    setInput("");
    await onSend(trimmed);
  };

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || uploading || sending) return;
    await onUploadFile(file);
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  return (
    <div className="flex h-full flex-col bg-slate-50">
      {/* Thread Subheader */}
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-white/80 px-4 py-2.5 sm:px-6">
        <p className="truncate text-xs font-semibold text-slate-800">
          {threadTitle || "New Chat"}
        </p>
        <span className="shrink-0 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
          {memoryCount > 0
            ? `Thread memory: ${memoryCount} msg${memoryCount === 1 ? "" : "s"}`
            : "New thread"}
        </span>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        <div className="mx-auto max-w-3xl">
          {loadingThread ? (
            <div className="flex min-h-[45vh] items-center justify-center text-xs text-slate-500">
              Loading conversation history...
            </div>
          ) : messages.length === 0 ? (
            <div className="flex min-h-[55vh] flex-col items-center justify-center text-center">
              <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-slate-900 text-lg font-bold text-white shadow-xs">
                C
              </div>
              <h2 className="text-xl font-semibold text-slate-900">
                What can I help you with?
              </h2>
              <p className="mt-1.5 max-w-md text-sm text-slate-500">
                Chat, solve math, query local MongoDB (with HITL approval for writes), create PDF/DOCX/PPTX documents, or generate images. All created files appear in the Generated Files panel.
              </p>

              <div className="mt-6 grid w-full max-w-xl grid-cols-1 gap-2.5 sm:grid-cols-2">
                {STARTER_PROMPTS.map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => onSend(item.prompt)}
                    disabled={sending}
                    className="rounded-xl border border-slate-200 bg-white p-3.5 text-left transition hover:border-slate-300 hover:bg-slate-50/80 disabled:opacity-50 cursor-pointer"
                  >
                    <p className="text-xs font-semibold text-slate-900">
                      {item.label}
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-xs text-slate-500">
                      {item.prompt}
                    </p>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {messages.map((msg) => {
                const isUser = msg.role === "user";
                return (
                  <div
                    key={msg.id}
                    className={`flex ${isUser ? "justify-end" : "justify-start"}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed sm:max-w-[78%] ${
                        isUser
                          ? "bg-slate-900 text-white"
                          : msg.isError
                            ? "border border-rose-200 bg-rose-50 text-rose-800"
                            : "border border-slate-200 bg-white text-slate-800 shadow-2xs"
                      }`}
                    >
                      {!isUser && msg.intent && (
                        <span className="mb-1.5 inline-block rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                          {msg.intent}
                        </span>
                      )}
                      <div className="wrap-break-word">
                        {msg.isStreaming && !msg.content ? (
                          <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                            <span className="h-2 w-2 animate-pulse rounded-full bg-slate-400" />
                            {msg.streamStatus || "Thinking..."}
                          </span>
                        ) : (
                          <>
                            {renderFormattedText(msg.content)}
                            {msg.isStreaming && (
                              <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-slate-400 align-middle" />
                            )}
                          </>
                        )}
                      </div>
                      {!isUser && (
                        <MessageAttachment
                          message={msg}
                          onPreview={onPreviewFile}
                        />
                      )}
                      {!isUser && msg.pending_approvals?.length > 0 && (
                        <div className="space-y-2">
                          {msg.pending_approvals.map((approval) => (
                            <DbApprovalCard
                              key={approval.approval_id}
                              approval={approval}
                              onApprove={onApproveDbWrite}
                              onReject={onRejectDbWrite}
                            />
                          ))}
                        </div>
                      )}
                      {!isUser && msg.rag_sources?.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2">
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                            Sources:
                          </span>
                          {msg.rag_sources.map((src) => (
                            <span
                              key={`${src.file_id}-${src.page ?? "all"}`}
                              className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600"
                            >
                              {src.filename}
                              {src.page ? `, p. ${src.page}` : ""}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              <div ref={endRef} />
            </div>
          )}
        </div>
      </div>

      {/* Input */}
      <div className="border-t border-slate-200 bg-white px-4 py-3 sm:px-6">
        <AttachedFiles
          files={attachedFiles}
          disabled={sending || uploading || loadingThread}
          onDetach={onDetachFile}
          onOpenLibrary={onOpenLibrary}
        />
        <form
          onSubmit={handleSubmit}
          className="mx-auto flex max-w-3xl items-end gap-2"
        >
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
            title="Upload a PDF"
            className="inline-flex h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            <UploadIcon />
            <span className="hidden sm:inline">{uploading ? "Indexing..." : "Upload"}</span>
          </button>

          <textarea
            rows={1}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              uploading
                ? "Uploading & indexing file for RAG..."
                : "Message ChatGun or ask about uploaded files..."
            }
            disabled={sending || loadingThread || uploading}
            className="max-h-36 min-h-[44px] flex-1 resize-none rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-slate-400 focus:bg-white focus:outline-none disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={!input.trim() || sending || loadingThread || uploading}
            className="inline-flex h-[44px] shrink-0 items-center justify-center rounded-xl bg-slate-900 px-4 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            {sending ? "Sending..." : "Send"}
          </button>
        </form>
      </div>
    </div>
  );
}
