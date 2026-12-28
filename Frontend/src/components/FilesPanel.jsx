import { useMemo, useState } from "react";
import { getErrorMessage, getPreviewUrl, triggerFileDownload } from "../utils/axios.jsx";
import {
  formatFileSize,
  formatTimestamp,
  getFileBadge,
  isAudioType,
  isImageType,
  isPreviewableType,
  isTabularType,
  isVideoType,
} from "../utils/fileHelpers.js";
import ChunksModal from "./ChunksModal.jsx";
import { BranchIcon, DocIcon, DownloadIcon, PreviewIcon, RefreshIcon, TrashIcon } from "./Icons.jsx";
import LineageModal from "./LineageModal.jsx";
import ConfirmAction from "./ui/ConfirmAction.jsx";
import EmptyState from "./ui/EmptyState.jsx";
import SearchInput from "./ui/SearchInput.jsx";

const FILTERS = [
  { id: "all", label: "All" },
  { id: "uploaded", label: "Uploaded" },
  { id: "generated", label: "Generated" },
  { id: "images", label: "Images" },
  { id: "media", label: "Video/Audio" },
  { id: "docs", label: "Docs" },
];

export default function FilesPanel({
  files,
  activeThreadId,
  attachedFiles,
  loading,
  error,
  onRefresh,
  onPreview,
  onDelete,
  onReindex,
  onJumpToMessage,
  onOpenSourceFile,
  onOpenMemory,
}) {
  const [filter, setFilter] = useState("all");
  const [scope, setScope] = useState("all");
  const [search, setSearch] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [downloadingId, setDownloadingId] = useState(null);
  const [reindexingId, setReindexingId] = useState(null);
  const [chunksFile, setChunksFile] = useState(null);
  const [lineageFile, setLineageFile] = useState(null);
  const [actionError, setActionError] = useState("");

  const filteredFiles = useMemo(() => {
    const query = search.trim().toLowerCase();
    return files.filter((file) => {
      const inThisChat =
        file.thread_id === activeThreadId ||
        attachedFiles.some((item) => item.file_id === file.file_id);
      if (scope === "thread" && !inThisChat) return false;
      const type = (file.file_type || "").toLowerCase();
      if (filter === "uploaded" && file.source !== "uploaded") return false;
      if (filter === "generated" && file.source === "uploaded") return false;
      if (filter === "images" && !isImageType(type)) return false;
      if (filter === "media" && !isVideoType(type) && !isAudioType(type)) return false;
      if (filter === "docs" && (isImageType(type) || isVideoType(type) || isAudioType(type))) {
        return false;
      }
      if (!query) return true;
      return (
        file.filename.toLowerCase().includes(query) ||
        (file.display_name || "").toLowerCase().includes(query) ||
        type.includes(query)
      );
    });
  }, [files, scope, activeThreadId, attachedFiles, filter, search]);

  const handleDownload = async (file) => {
    setActionError("");
    setDownloadingId(file.file_id);
    try {
      await triggerFileDownload(file.file_id, file.filename);
    } catch (err) {
      setActionError(getErrorMessage(err, "Failed to download file"));
    } finally {
      setDownloadingId(null);
    }
  };

  const handleReindex = async (fileId) => {
    if (!onReindex || reindexingId) return;
    setActionError("");
    setReindexingId(fileId);
    try {
      await onReindex(fileId);
    } catch (err) {
      setActionError(getErrorMessage(err, "Re-index failed"));
    } finally {
      setReindexingId(null);
    }
  };

  const handleDelete = async (fileId) => {
    setActionError("");
    setDeletingId(fileId);
    try {
      await onDelete(fileId);
      setConfirmDeleteId(null);
    } catch (err) {
      setActionError(getErrorMessage(err, "Failed to delete file"));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <aside
      aria-label="Generated and uploaded files"
      className="flex h-full flex-col bg-white dark:bg-slate-900"
    >
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Files</h2>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {files.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          title="Refresh files"
          aria-label="Refresh files"
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 cursor-pointer"
        >
          <RefreshIcon className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      <div className="space-y-2.5 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-800">
          {[
            ["all", "All Files"],
            ["thread", "This Chat"],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setScope(id)}
              className={`flex-1 rounded-md py-1 text-xs font-medium transition cursor-pointer ${
                scope === id
                  ? "bg-white text-slate-900 shadow-2xs dark:bg-slate-900 dark:text-slate-100"
                  : "text-slate-600 dark:text-slate-400"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <SearchInput value={search} onChange={setSearch} placeholder="Search files..." />

        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                filter === item.id
                  ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200/70 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {(error || actionError) && (
          <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300">
            {actionError || error}
          </div>
        )}

        {loading && files.length === 0 ? (
          <div className="space-y-2.5" aria-label="Loading files">
            <div className="h-20 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
            <div className="h-20 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800" />
          </div>
        ) : filteredFiles.length === 0 ? (
          <EmptyState
            icon={<DocIcon />}
            title={files.length === 0 ? "No files yet" : "No matching files"}
            description={
              files.length === 0
                ? "Upload PDF, DOCX, PPTX, MD, code, CSV, or Excel files — or ask ChatGun to create one."
                : "Try clearing the search or filter."
            }
          />
        ) : (
          <ul className="space-y-2.5">
            {filteredFiles.map((file) => {
              const badge = getFileBadge(file.file_type);
              const isImage = isImageType(file.file_type);
              const canPreview = isPreviewableType(file.file_type);
              const isConfirming = confirmDeleteId === file.file_id;
              const isDeleting = deletingId === file.file_id;
              const isDownloading = downloadingId === file.file_id;
              const isReindexing = reindexingId === file.file_id;
              const isUploaded = file.source === "uploaded";
              const isFailed = file.index_status === "failed";
              const hasTables = isTabularType(file.file_type) || (file.rag_tables?.length || 0) > 0;

              return (
                <li
                  key={file.file_id}
                  className="rounded-xl border border-slate-200 bg-white p-3 transition hover:border-slate-300 dark:border-slate-800 dark:bg-slate-800/50 dark:hover:border-slate-700"
                >
                  <div className="flex items-start gap-3">
                    {isImage ? (
                      <button
                        type="button"
                        onClick={() => onPreview(file)}
                        className="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-800 cursor-pointer"
                        title="Preview image"
                        aria-label={`Preview ${file.display_name || file.filename}`}
                      >
                        <img
                          src={getPreviewUrl(file.file_id)}
                          alt={file.filename}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      </button>
                    ) : (
                      <div
                        className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border text-[11px] font-bold ${badge.classes}`}
                      >
                        {badge.label}
                      </div>
                    )}

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p
                          className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100"
                          title={file.filename}
                        >
                          {file.display_name || file.filename}
                        </p>
                        {isUploaded && (
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                              isFailed
                                ? "bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300"
                                : hasTables
                                  ? "bg-teal-50 text-teal-700 dark:bg-teal-500/15 dark:text-teal-300"
                                  : "bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300"
                            }`}
                          >
                            {isFailed
                              ? "Index failed"
                              : hasTables
                                ? `SQL (${file.rag_tables?.length || 1})`
                                : file.rag_indexed
                                  ? `RAG (${file.rag_chunks})`
                                  : "Uploaded"}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {formatFileSize(file.file_size)}
                        {file.created_at ? ` • ${formatTimestamp(file.created_at)}` : ""}
                      </p>

                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        {isConfirming ? (
                          <ConfirmAction
                            label="Delete?"
                            busyLabel="Deleting..."
                            busy={isDeleting}
                            onConfirm={() => handleDelete(file.file_id)}
                            onCancel={() => setConfirmDeleteId(null)}
                          />
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => onPreview(file)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                              title={canPreview ? "Preview file" : "Open file info / download"}
                            >
                              <PreviewIcon />
                              Preview
                            </button>
                            {isUploaded && (
                              <button
                                type="button"
                                onClick={() => setChunksFile(file)}
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                                title="View indexed chunks & DuckDB tables"
                              >
                                Chunks
                              </button>
                            )}
                            {isUploaded && onReindex && (
                              <button
                                type="button"
                                disabled={isReindexing}
                                onClick={() => handleReindex(file.file_id)}
                                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                                title="Re-index file into Hybrid RAG"
                              >
                                <RefreshIcon className={`h-3 w-3 ${isReindexing ? "animate-spin" : ""}`} />
                                {isReindexing ? "..." : "Re-index"}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setLineageFile(file)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                              title="View artifact lineage"
                            >
                              <BranchIcon className="h-3 w-3" />
                              Lineage
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDownload(file)}
                              disabled={isDownloading}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
                              title="Download file"
                            >
                              <DownloadIcon className="h-3 w-3" />
                              {isDownloading ? "..." : "DL"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(file.file_id)}
                              className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-rose-600 transition hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-500/15 cursor-pointer"
                              title="Delete file"
                              aria-label={`Delete ${file.display_name || file.filename}`}
                            >
                              <TrashIcon />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {chunksFile && <ChunksModal file={chunksFile} onClose={() => setChunksFile(null)} />}
      {lineageFile && (
        <LineageModal
          file={lineageFile}
          onClose={() => setLineageFile(null)}
          onJumpToMessage={onJumpToMessage}
          onOpenSourceFile={onOpenSourceFile}
          onOpenMemory={onOpenMemory}
        />
      )}
    </aside>
  );
}
