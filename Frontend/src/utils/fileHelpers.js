const IMAGE_TYPES = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
const VIDEO_TYPES = new Set(["mp4", "webm", "mov"]);
const AUDIO_TYPES = new Set(["mp3", "wav", "ogg", "m4a"]);
const TABULAR_TYPES = new Set(["csv", "tsv", "xlsx", "xls"]);
const TEXT_TYPES = new Set(["txt", "md", "markdown", "csv", "tsv", "json"]);
const PREVIEWABLE_TYPES = new Set([
  "pdf",
  ...IMAGE_TYPES,
  ...VIDEO_TYPES,
  ...AUDIO_TYPES,
  ...TEXT_TYPES,
]);

export const RAG_SUPPORTED_EXTENSIONS = [
  "pdf", "docx", "pptx", "xlsx", "xls", "csv", "tsv",
  "md", "markdown", "txt", "rst", "log",
  "py", "js", "jsx", "ts", "tsx", "mjs", "cjs",
  "java", "go", "rs", "c", "cpp", "h", "hpp", "cs",
  "rb", "php", "sql", "sh", "ps1", "json", "yaml", "yml",
  "toml", "xml", "html", "css",
];

const RAG_EXT_SET = new Set(RAG_SUPPORTED_EXTENSIONS);

export const RAG_ACCEPT_ATTR = RAG_SUPPORTED_EXTENSIONS.map((e) => `.${e}`).join(",");

export function isSupportedRagFile(file) {
  if (!file?.name) return false;
  const parts = file.name.toLowerCase().split(".");
  const ext = parts.length > 1 ? parts.pop() : "";
  return RAG_EXT_SET.has(ext);
}

export function isTabularType(fileType) {
  return TABULAR_TYPES.has((fileType || "").toLowerCase());
}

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
    return { label: "PDF", classes: "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/40" };
  }
  if (type === "docx") {
    return { label: "DOCX", classes: "bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/40" };
  }
  if (type === "pptx") {
    return { label: "PPTX", classes: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/40" };
  }
  if (TABULAR_TYPES.has(type)) {
    return { label: type.toUpperCase(), classes: "bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-500/15 dark:text-teal-300 dark:border-teal-500/40" };
  }
  if (type === "md" || type === "markdown" || type === "txt") {
    return { label: type.toUpperCase().slice(0, 4), classes: "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/40" };
  }
  if (["py", "js", "jsx", "ts", "tsx", "sql", "json", "yaml", "yml", "go", "rs", "java"].includes(type)) {
    return { label: type.toUpperCase().slice(0, 4), classes: "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/15 dark:text-violet-300 dark:border-violet-500/40" };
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
    classes: "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
  };
}
