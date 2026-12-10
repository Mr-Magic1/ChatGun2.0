const IMAGE_TYPES = new Set(["png", "jpg", "jpeg", "webp"]);
const PREVIEWABLE_TYPES = new Set(["pdf", "png", "jpg", "jpeg", "webp"]);

export function isImageType(fileType) {
  return IMAGE_TYPES.has((fileType || "").toLowerCase());
}

export function isPreviewableType(fileType) {
  return PREVIEWABLE_TYPES.has((fileType || "").toLowerCase());
}

export function formatFileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatTimestamp(isoString) {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function getFileBadge(fileType) {
  const type = (fileType || "").toLowerCase();
  if (type === "pdf") {
    return { label: "PDF", classes: "bg-rose-50 text-rose-700 border-rose-200" };
  }
  if (type === "docx") {
    return { label: "DOCX", classes: "bg-blue-50 text-blue-700 border-blue-200" };
  }
  if (type === "pptx") {
    return { label: "PPTX", classes: "bg-amber-50 text-amber-700 border-amber-200" };
  }
  if (IMAGE_TYPES.has(type)) {
    return {
      label: type.toUpperCase(),
      classes: "bg-emerald-50 text-emerald-700 border-emerald-200",
    };
  }
  return {
    label: (type || "FILE").toUpperCase(),
    classes: "bg-slate-100 text-slate-700 border-slate-200",
  };
}
