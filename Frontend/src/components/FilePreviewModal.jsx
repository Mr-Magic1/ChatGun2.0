import { useEffect, useState } from "react";
import { getPreviewUrl, triggerFileDownload } from "../utils/axios.jsx";
import {
  formatFileSize,
  formatTimestamp,
  getFileBadge,
  isAudioType,
  isImageType,
  isPreviewableType,
  isVideoType,
} from "../utils/fileHelpers.js";
import { BranchIcon, CloseIcon, ColumnsIcon, DocIcon, DownloadIcon } from "./Icons.jsx";
import LineageModal from "./LineageModal.jsx";
import PdfCitationViewer from "./PdfCitationViewer.jsx";

export default function FilePreviewModal({
  file,
  onClose,
  onPinSplitView,
  onJumpToMessage,
  onOpenSourceFile,
  onOpenMemory,
}) {
  const [showLineage, setShowLineage] = useState(false);
  useEffect(() => {
    if (!file) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [file, onClose]);

  if (!file) return null;

  const badge = getFileBadge(file.file_type);
  const displayName = file.display_name || file.filename;
  const previewUrl = getPreviewUrl(file.file_id);
  const canPreview = isPreviewableType(file.file_type);
  const isPdf = (file.file_type || "").toLowerCase() === "pdf";
  const isImage = isImageType(file.file_type);
  const isVideo = isVideoType(file.file_type);
  const isAudio = isAudioType(file.file_type);
  const targetPage = file.page || file.initialPage || 1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${displayName}`}
    >
      <div
        className="flex h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className={`shrink-0 rounded-md border px-2 py-0.5 text-xs font-semibold ${badge.classes}`}>
              {badge.label}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                  {displayName}
                </h3>
                {isPdf && file.page && (
                  <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                    p. {file.page}
                  </span>
                )}
              </div>
              {(file.file_size != null || file.created_at) && (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {[formatFileSize(file.file_size), formatTimestamp(file.created_at)]
                    .filter(Boolean)
                    .join(" • ")}
                </p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setShowLineage(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 cursor-pointer"
              title="View artifact lineage"
            >
              <BranchIcon className="h-3.5 w-3.5" />
              Lineage
            </button>
            {isPdf && onPinSplitView && (
              <button
                type="button"
                onClick={() => onPinSplitView(file)}
                className="hidden items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 lg:inline-flex cursor-pointer"
                title="Pin PDF beside chat"
              >
                <ColumnsIcon />
                Split View
              </button>
            )}
            <button
              type="button"
              onClick={() => triggerFileDownload(file.file_id, file.filename)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 cursor-pointer"
            >
              <DownloadIcon />
              Download
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200 cursor-pointer"
              aria-label="Close preview"
            >
              <CloseIcon />
            </button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-slate-50 dark:bg-slate-950">
          {!canPreview ? (
            <div className="max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center shadow-xs dark:border-slate-800 dark:bg-slate-900">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                <DocIcon className="h-6 w-6" />
              </div>
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                Inline preview is not supported for {badge.label} files
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Download this file to open it in Word, PowerPoint, or LibreOffice.
              </p>
              <button
                type="button"
                onClick={() => triggerFileDownload(file.file_id, file.filename)}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 cursor-pointer"
              >
                Download {badge.label}
              </button>
            </div>
          ) : isPdf ? (
            <PdfCitationViewer
              key={`${file.file_id}-${targetPage}-${file.char_start ?? ""}`}
              fileId={file.file_id}
              initialPage={targetPage}
              highlightText={file.excerpt || file.highlightText || ""}
              charStart={file.char_start}
              charEnd={file.char_end}
            />
          ) : isImage ? (
            <img
              src={previewUrl}
              alt={displayName}
              className="m-4 max-h-[75vh] w-auto rounded-lg border border-slate-200 bg-white object-contain shadow-xs dark:border-slate-700"
            />
          ) : isVideo ? (
            <video
              src={previewUrl}
              controls
              className="m-4 max-h-[75vh] w-full rounded-lg border border-slate-200 bg-black shadow-xs dark:border-slate-700"
            />
          ) : isAudio ? (
            <div className="m-4 w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center shadow-xs dark:border-slate-800 dark:bg-slate-900">
              <p className="mb-3 truncate text-sm font-medium text-slate-800 dark:text-slate-200">
                {displayName}
              </p>
              <audio src={previewUrl} controls className="w-full" />
            </div>
          ) : (
            <iframe
              src={previewUrl}
              title={displayName}
              className="h-full w-full bg-white"
            />
          )}
        </div>
      </div>

      {showLineage && (
        <LineageModal
          file={file}
          onClose={() => setShowLineage(false)}
          onJumpToMessage={(tid, mid) => {
            setShowLineage(false);
            onClose();
            onJumpToMessage?.(tid, mid);
          }}
          onOpenSourceFile={(src) => {
            setShowLineage(false);
            onOpenSourceFile?.(src);
          }}
          onOpenMemory={(mid) => {
            setShowLineage(false);
            onClose();
            onOpenMemory?.(mid);
          }}
        />
      )}
    </div>
  );
}
