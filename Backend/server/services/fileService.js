import crypto from "crypto";
import path from "path";
import File from "../models/fileSchema.js";
import Thread from "../models/threadSchema.js";
import { HttpError } from "../utils/httpError.js";
import ai from "./aiService.js";
import { deleteCloudFile, getFileStreamResponse, uploadFileToCloud } from "./storage.js";
import { ensureThread, findThread } from "./threadService.js";

const MAX_FILES_PER_CHAT = 15;
const MAX_REINDEX_BYTES = 25 * 1024 * 1024;
export const newId = () => crypto.randomUUID().replace(/-/g, "");

const MIME_BY_EXT = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  rst: "text/plain",
  log: "text/plain",
  py: "text/x-python",
  js: "text/javascript",
  jsx: "text/javascript",
  ts: "text/typescript",
  tsx: "text/typescript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  java: "text/x-java-source",
  go: "text/x-go",
  rs: "text/x-rust",
  c: "text/x-c",
  cpp: "text/x-c++src",
  h: "text/x-c",
  hpp: "text/x-c++hdr",
  cs: "text/plain",
  rb: "text/x-ruby",
  php: "text/x-php",
  sql: "application/sql",
  sh: "text/x-shellscript",
  ps1: "text/plain",
  json: "application/json",
  yaml: "text/yaml",
  yml: "text/yaml",
  toml: "text/plain",
  xml: "application/xml",
  html: "text/html",
  css: "text/css",
};

const OOXML_EXTS = new Set(["docx", "pptx", "xlsx"]);
const BINARY_EXTS = new Set(["pdf", "docx", "pptx", "xlsx", "xls"]);

function validateUploadedFile(filename, buffer) {
  const ext = path.extname(filename || "").toLowerCase().replace(/^\./, "");
  const mimeType = MIME_BY_EXT[ext];
  if (!mimeType) {
    throw new HttpError(
      415,
      `Unsupported file format (.${ext || "unknown"}). Supported: PDF, DOCX, PPTX, MD, TXT, code files, CSV, and Excel.`
    );
  }
  if (ext === "pdf" && buffer.subarray(0, 5).toString() !== "%PDF-") {
    throw new HttpError(415, "File extension is .pdf but header is not a valid PDF.");
  }
  if (OOXML_EXTS.has(ext) && !(buffer[0] === 0x50 && buffer[1] === 0x4b)) {
    throw new HttpError(415, `File extension is .${ext} but header is not a valid Office ZIP archive.`);
  }
  if (!BINARY_EXTS.has(ext) && buffer.subarray(0, 4096).includes(0)) {
    throw new HttpError(415, `File .${ext} appears to contain binary data.`);
  }
  return { ext, mimeType };
}

// Store the bytes in Cloudinary/local_disk and the record in MongoDB
export async function saveFile(userId, buffer, details) {
  const fileId = details.fileId || newId();
  const { storagePath, cloudUrl } = await uploadFileToCloud({
    buffer,
    filename: details.filename,
    mimeType: details.mimeType,
    fileId,
  });
  try {
    return await File.create({
      ...details,
      fileId,
      userId,
      fileSize: buffer.length,
      storagePath,
      cloudUrl,
    });
  } catch (err) {
    await deleteCloudFile(storagePath);
    throw err;
  }
}

async function indexWithAi(userId, fileId, buffer, filename, mimeType) {
  const form = new FormData();
  form.append("file", new Blob([buffer], { type: mimeType || "application/octet-stream" }), filename);
  form.append("file_id", fileId);
  form.append("user_id", userId);
  try {
    return (await ai.post("/rag/files", form)).data;
  } catch (err) {
    if (err.response?.status === 422) throw new HttpError(422, err.response.data.detail);
    throw new HttpError(502, `Could not index ${filename}. Please try again.`);
  }
}

const removeVectors = (userId, fileId) =>
  ai.delete(`/rag/files/${fileId}`, { params: { user_id: userId } });

// Upload once: identical content (sha256) is never stored or embedded twice
export async function addUploadedFile(userId, upload) {
  if (!upload) throw new HttpError(400, "No file uploaded");
  const { buffer, originalname } = upload;
  const filename = (originalname || "document.pdf").trim() || "document.pdf";
  const { ext, mimeType } = validateUploadedFile(filename, buffer);

  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  const existing = await File.findOne({ userId, sha256 });
  if (existing) {
    return { file: existing, reused: true, duplicate_of: existing.filename };
  }

  const fileId = newId();
  const indexed = await indexWithAi(userId, fileId, buffer, filename, mimeType);
  try {
    const file = await saveFile(userId, buffer, {
      fileId,
      sha256,
      filename,
      displayName: filename,
      fileType: ext,
      mimeType,
      source: "uploaded",
      ragChunks: indexed.chunks || 0,
      ragTables: indexed.tables || [],
      indexStatus: "indexed",
      indexError: "",
    });
    return { file, reused: false, duplicate_of: null };
  } catch (err) {
    try {
      await removeVectors(userId, fileId);
    } catch (vecErr) {
      console.warn("Vector cleanup failed after upload error:", vecErr.message);
    }
    if (err.code !== 11000) throw err;
    const dup = await File.findOne({ userId, sha256 });
    if (!dup) throw err;
    return { file: dup, reused: true, duplicate_of: dup.filename || null };
  }
}

export const addPdf = addUploadedFile;

async function readStoredFileBuffer(file) {
  const res = await getFileStreamResponse(file);
  if (!res?.stream) throw new HttpError(404, "Stored file bytes could not be loaded.");
  const parts = [];
  let total = 0;
  for await (const chunk of res.stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_REINDEX_BYTES) {
      res.stream.destroy?.();
      throw new HttpError(413, "File exceeds 25 MB re-index limit.");
    }
    parts.push(buf);
  }
  return Buffer.concat(parts);
}

export async function reindexFile(userId, fileId) {
  const file = await findFile(userId, fileId);
  if (file.source !== "uploaded") {
    throw new HttpError(400, "Only uploaded RAG files can be re-indexed.");
  }
  try {
    const buffer = await readStoredFileBuffer(file);
    const indexed = await indexWithAi(userId, file.fileId, buffer, file.filename, file.mimeType);
    file.ragChunks = indexed.chunks || 0;
    file.ragTables = indexed.tables || [];
    file.indexStatus = "indexed";
    file.indexError = "";
    await file.save();
    return { file, indexed };
  } catch (err) {
    file.indexStatus = "failed";
    file.indexError = err.message || "Re-index failed";
    await file.save();
    throw err;
  }
}

export async function getFileChunks(userId, fileId, limit = 200) {
  const file = await findFile(userId, fileId);
  const { data } = await ai.get(`/rag/files/${encodeURIComponent(fileId)}/chunks`, {
    params: { user_id: userId, limit },
  });
  return {
    file_id: file.fileId,
    filename: file.displayName || file.filename,
    file_type: file.fileType,
    ...data,
  };
}

export async function queryRagTables(userId, { file_ids, sql, limit = 100 }) {
  if (!Array.isArray(file_ids) || !file_ids.length) {
    throw new HttpError(400, "file_ids must be a non-empty array.");
  }
  const owned = await File.countDocuments({ userId, fileId: { $in: file_ids } });
  if (owned !== new Set(file_ids).size) {
    throw new HttpError(404, "One or more selected files were not found.");
  }
  try {
    const { data } = await ai.post("/rag/tables/query", {
      user_id: userId,
      file_ids,
      sql,
      limit,
    });
    return data;
  } catch (err) {
    if (err.response?.status === 400) throw new HttpError(400, err.response.data.detail);
    throw err;
  }
}

// "Import into this chat": only links ids, nothing is embedded again
export async function attachFiles(userId, threadId, fileIds) {
  if (!Array.isArray(fileIds) || !fileIds.length || !fileIds.every((id) => typeof id === "string")) {
    throw new HttpError(400, "file_ids must be a list of file ids");
  }
  const ids = [...new Set(fileIds)];
  const owned = await File.countDocuments({
    userId,
    fileId: { $in: ids },
    source: "uploaded",
    sha256: { $exists: true },
  });
  if (owned !== ids.length) throw new HttpError(404, "File not found in your library");

  const thread = await ensureThread(userId, threadId);
  if (new Set([...thread.fileIds, ...ids]).size > MAX_FILES_PER_CHAT) {
    throw new HttpError(400, `A chat can use up to ${MAX_FILES_PER_CHAT} files`);
  }
  await Thread.updateOne({ userId, threadId }, { $addToSet: { fileIds: { $each: ids } } });
  return listAttached(userId, threadId);
}

export async function detachFile(userId, threadId, fileId) {
  await findThread(userId, threadId);
  await Thread.updateOne({ userId, threadId }, { $pull: { fileIds: fileId } });
  return listAttached(userId, threadId);
}

export async function listAttached(userId, threadId) {
  const thread = await Thread.findOne({ userId, threadId });
  if (!thread?.fileIds.length) return [];
  return File.find({ userId, fileId: { $in: [...thread.fileIds] } });
}

export async function findFile(userId, fileId) {
  const file = await File.findOne({ userId, fileId });
  if (!file) throw new HttpError(404, "File not found");
  return file;
}

export function listFiles(userId) {
  return File.find({ userId }).sort({ createdAt: -1 });
}

export async function removeFile(userId, fileId) {
  const file = await findFile(userId, fileId);
  if (file.source === "uploaded") {
    try {
      await removeVectors(userId, fileId);
    } catch (err) {
      console.warn("AI vector delete skipped while removing file:", err.message);
    }
  }
  await deleteCloudFile(file.storagePath);
  await Thread.updateMany({ userId }, { $pull: { fileIds: fileId } });
  await File.deleteOne({ userId, fileId });
}
