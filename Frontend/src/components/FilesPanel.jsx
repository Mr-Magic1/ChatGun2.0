import { useMemo, useState } from "react";
import { getErrorMessage, getPreviewUrl, triggerFileDownload } from "../utils/axios.jsx";
import {
  formatFileSize,
  formatTimestamp,
  getFileBadge,
  isAudioType,
  isImageType,
  isPreviewableType,
  isVideoType,
} from "../utils/fileHelpers.js";
import { DocIcon, DownloadIcon, PreviewIcon, RefreshIcon, TrashIcon } from "./Icons.jsx";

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
}) {
  const [filter, setFilter] = useState("all");
  const [scope, setScope] = useState("all");
  const [search, setSearch] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [downloadingId, setDownloadingId] = useState(null);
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
    <aside className="flex h-full flex-col bg-white">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-slate-900">Generated Files</h2>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
            {files.length}
          </span>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          title="Refresh files"
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
        >
          <RefreshIcon className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      <div className="space-y-2.5 border-b border-slate-200 px-4 py-3">
        <div className="flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
          {[
            ["all", "All Files"],
            ["thread", "This Chat"],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setScope(id)}
              className={`flex-1 rounded-md py-1 text-xs font-medium transition cursor-pointer ${
                scope === id ? "bg-white text-slate-900 shadow-2xs" : "text-slate-600"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search files..."
          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-400 focus:bg-white focus:outline-none"
        />

        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                filter === item.id
                  ? "bg-slate-900 text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200/70"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3">
        {(error || actionError) && (
          <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {actionError || error}
          </div>
        )}

        {loading && files.length === 0 ? (
          <div className="flex h-40 items-center justify-center text-xs text-slate-500">
            Loading files...
          </div>
        ) : filteredFiles.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center px-4 text-center">
            <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-400">
              <DocIcon />
            </div>
            <p className="text-xs font-medium text-slate-700">
              {files.length === 0 ? "No generated files yet" : "No matching files"}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              {files.length === 0
                ? "Ask ChatGun to create a PDF, DOCX, PPTX, or image."
                : "Try clearing the search or filter."}
            </p>
          </div>
        ) : (
          <ul className="space-y-2.5">
            {filteredFiles.map((file) => {
              const badge = getFileBadge(file.file_type);
              const isImage = isImageType(file.file_type);
              const canPreview = isPreviewableType(file.file_type);
              const isConfirming = confirmDeleteId === file.file_id;
              const isDeleting = deletingId === file.file_id;
              const isDownloading = downloadingId === file.file_id;

              return (
                <li
                  key={file.file_id}
                  className="rounded-xl border border-slate-200 bg-white p-3 transition hover:border-slate-300"
                >
                  <div className="flex items-start gap-3">
                    {isImage ? (
                      <button
                        type="button"
                        onClick={() => onPreview(file)}
                        className="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-100 cursor-pointer"
                        title="Preview image"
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
                      <div className="flex items-center gap-1.5">
                        <p className="truncate text-xs font-semibold text-slate-900" title={file.filename}>
                          {file.display_name || file.filename}
                        </p>
                        {file.source === "uploaded" && (
                          <span className="shrink-0 rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-medium text-sky-700">
                            {file.rag_indexed ? `RAG (${file.rag_chunks})` : "Uploaded"}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {formatFileSize(file.file_size)}
                        {file.created_at ? ` • ${formatTimestamp(file.created_at)}` : ""}
                      </p>

                      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                        {isConfirming ? (
                          <>
                            <span className="text-[11px] font-medium text-rose-600">Delete?</span>
                            <button
                              type="button"
                              onClick={() => handleDelete(file.file_id)}
                              disabled={isDeleting}
                              className="rounded-md bg-rose-600 px-2 py-1 text-[11px] font-medium text-white transition hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                            >
                              {isDeleting ? "Deleting..." : "Confirm"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              disabled={isDeleting}
                              className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 transition hover:bg-slate-50 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => onPreview(file)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50 cursor-pointer"
                              title={canPreview ? "Preview file" : "Open file info / download"}
                            >
                              <PreviewIcon />
                              Preview
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDownload(file)}
                              disabled={isDownloading}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
                              title="Download file"
                            >
                              <DownloadIcon className="h-3 w-3" />
                              {isDownloading ? "..." : "Download"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(file.file_id)}
                              className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-rose-600 transition hover:bg-rose-50 cursor-pointer"
                              title="Delete file"
                            >
                              <TrashIcon />
                              Delete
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
    </aside>
  );
}
