import { useEffect } from "react";
import { getPreviewUrl, triggerFileDownload } from "../utils/axios.jsx";
import {
  formatFileSize,
  formatTimestamp,
  getFileBadge,
  isImageType,
  isPreviewableType,
} from "../utils/fileHelpers.js";

export default function FilePreviewModal({ file, onClose }) {
  useEffect(() => {
    if (!file) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [file, onClose]);

  if (!file) return null;

  const badge = getFileBadge(file.file_type);
  const previewUrl = getPreviewUrl(file.file_id);
  const canPreview = isPreviewableType(file.file_type);
  const isImage = isImageType(file.file_type);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-xs"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${file.filename}`}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className={`shrink-0 rounded-md border px-2 py-0.5 text-xs font-semibold ${badge.classes}`}
            >
              {badge.label}
            </span>
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold text-slate-900">
                {file.filename}
              </h3>
              {(file.file_size != null || file.created_at) && (
                <p className="text-xs text-slate-500">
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
              onClick={() => triggerFileDownload(file.filename)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-slate-800 cursor-pointer"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              Download
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              aria-label="Close preview"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>

        <div className="flex flex-1 items-center justify-center overflow-auto bg-slate-50 p-4">
          {!canPreview ? (
            <div className="max-w-md rounded-xl border border-slate-200 bg-white p-6 text-center shadow-xs">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-500">
                <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <polyline points="14 2 14 8 20 8" />
                </svg>
              </div>
              <p className="text-sm font-medium text-slate-900">
                Inline preview is not supported for {badge.label} files
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Download this file to open it in Word, PowerPoint, or LibreOffice.
              </p>
              <button
                type="button"
                onClick={() => triggerFileDownload(file.filename)}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-slate-800 cursor-pointer"
              >
                Download {badge.label}
              </button>
            </div>
          ) : isImage ? (
            <img
              src={previewUrl}
              alt={file.filename}
              className="max-h-[75vh] w-auto rounded-lg border border-slate-200 bg-white object-contain shadow-xs"
            />
          ) : (
            <iframe
              src={previewUrl}
              title={file.filename}
              className="h-[75vh] w-full rounded-lg border border-slate-200 bg-white"
            />
          )}
        </div>
      </div>
    </div>
  );
}
