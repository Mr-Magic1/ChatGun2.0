const IMAGE_TYPES = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
const VIDEO_TYPES = new Set(["mp4", "webm", "mov"]);
const AUDIO_TYPES = new Set(["mp3", "wav", "ogg"]);
const TEXT_TYPES = new Set(["txt", "md", "csv", "json"]);
const PREVIEWABLE_TYPES = new Set([
  "pdf",
  ...IMAGE_TYPES,
  ...VIDEO_TYPES,
  ...AUDIO_TYPES,
  ...TEXT_TYPES,
]);

export function isImageType(fileType) {
  return IMAGE_TYPES.has((fileType || "").toLowerCase());
}

export function isVideoType(fileType) {
  return VIDEO_TYPES.has((fileType || "").toLowerCase());
}

export function isAudioType(fileType) {
  return AUDIO_TYPES.has((fileType || "").toLowerCase());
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
    return { label: type.toUpperCase(), classes: "bg-emerald-50 text-emerald-700 border-emerald-200" };
  }
  if (VIDEO_TYPES.has(type)) {
    return { label: type.toUpperCase(), classes: "bg-purple-50 text-purple-700 border-purple-200" };
  }
  if (AUDIO_TYPES.has(type)) {
    return { label: type.toUpperCase(), classes: "bg-indigo-50 text-indigo-700 border-indigo-200" };
  }
  return {
    label: (type || "FILE").toUpperCase().slice(0, 5),
    classes: "bg-slate-100 text-slate-700 border-slate-200",
  };
}
