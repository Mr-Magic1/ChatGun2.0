import * as files from "../services/fileService.js";
import { getFileStreamResponse } from "../services/storage.js";
import { formatFileRecord } from "../utils/helpers.js";
import { HttpError } from "../utils/httpError.js";

const INLINE = new Set([
  "pdf", "jpg", "jpeg", "png", "webp", "gif", "mp4", "webm", "mov", "mp3", "wav", "ogg", "m4a",
  "txt", "md", "markdown", "csv", "tsv", "json",
]);

export async function listLibrary(req, res) {
  const docs = await files.listFiles(req.userId);
  res.json({ success: true, total_files: docs.length, files: docs.map(formatFileRecord) });
}

// Upload any supported RAG file; with thread_id it is also attached to that chat
export async function uploadFile(req, res) {
  const { file, reused, duplicate_of } = await files.addUploadedFile(req.userId, req.file);
  const threadId = req.body?.thread_id;
  const attached = threadId ? await files.attachFiles(req.userId, threadId, [file.fileId]) : [];
  res.status(reused ? 200 : 201).json({
    success: true,
    reused,
    duplicate_of,
    file: formatFileRecord(file),
    attached: attached.map(formatFileRecord),
  });
}

export async function listChunks(req, res) {
  const result = await files.getFileChunks(req.userId, req.params.id, Number(req.query.limit) || 200);
  res.json({ success: true, ...result });
}

export async function getLineage(req, res) {
  const doc = await files.findFile(req.userId, req.params.id);
  const formatted = formatFileRecord(doc);
  res.json({ success: true, file_id: formatted.file_id, lineage: formatted.lineage });
}

export async function reindex(req, res) {
  const { file, indexed } = await files.reindexFile(req.userId, req.params.id);
  res.json({ success: true, file: formatFileRecord(file), indexed });
}

export async function queryTables(req, res) {
  const result = await files.queryRagTables(req.userId, req.body || {});
  res.json({ success: true, ...result });
}

async function send(req, res, disposition) {
  const file = await files.findFile(req.userId, req.params.id);
  if (disposition === "inline" && !INLINE.has(file.fileType)) {
    throw new HttpError(415, "Preview is not supported for this file type");
  }
  const rangeHeader = disposition === "inline" ? req.headers.range || null : null;
  const result = await getFileStreamResponse(file, rangeHeader);
  if (!result) throw new HttpError(404, "File is missing from storage");

  res.set({
    "Content-Type": file.mimeType, // set by our own code, never by the uploader
    "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    "X-Content-Type-Options": "nosniff",
    ...result.headers,
  });

  if (result.status === 416 || !result.stream) {
    res.status(416).end();
    return;
  }

  res.status(result.status);
  result.stream.on("error", () => res.destroy());
  result.stream.pipe(res);
}

export const previewFile = (req, res) => send(req, res, "inline");
export const downloadFile = (req, res) => send(req, res, "attachment");

export async function deleteFile(req, res) {
  await files.removeFile(req.userId, req.params.id);
  res.json({ success: true, file_id: req.params.id });
}
