import crypto from "crypto";
import File from "../models/fileSchema.js";
import Thread from "../models/threadSchema.js";
import { HttpError } from "../utils/httpError.js";
import ai from "./aiService.js";
import { deleteCloudFile, uploadFileToCloud } from "./storage.js";
import { ensureThread, findThread } from "./threadService.js";

const MAX_FILES_PER_CHAT = 10;
export const newId = () => crypto.randomUUID().replace(/-/g, "");

// Store the bytes in Cloudinary and the record in MongoDB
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

async function indexPdf(userId, fileId, buffer, filename) {
  const form = new FormData();
  form.append("file", new Blob([buffer], { type: "application/pdf" }), filename);
  form.append("file_id", fileId);
  form.append("user_id", userId);
  try {
    return (await ai.post("/rag/files", form)).data;
  } catch (err) {
    if (err.response?.status === 422) throw new HttpError(422, err.response.data.detail);
    throw new HttpError(502, "Could not process the PDF. Please try again.");
  }
}

const removeVectors = (userId, fileId) =>
  ai.delete(`/rag/files/${fileId}`, { params: { user_id: userId } });

// Upload once: the same PDF is never stored or embedded a second time
export async function addPdf(userId, upload) {
  if (!upload) throw new HttpError(400, "No file uploaded");
  const { buffer, originalname } = upload;
  const filename = (originalname || "document.pdf").trim() || "document.pdf";
  if (buffer.subarray(0, 5).toString() !== "%PDF-") {
    throw new HttpError(415, "Only PDF files are supported for now");
  }

  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
  const existing = await File.findOne({ userId, sha256 });
  if (existing) return { file: existing, reused: true };

  const fileId = newId();
  const { chunks } = await indexPdf(userId, fileId, buffer, filename);
  try {
    const file = await saveFile(userId, buffer, {
      fileId,
      sha256,
      filename,
      displayName: filename,
      fileType: "pdf",
      mimeType: "application/pdf",
      source: "uploaded",
      ragChunks: chunks,
    });
    return { file, reused: false };
  } catch (err) {
    await removeVectors(userId, fileId);
    if (err.code !== 11000) throw err; // 11000: same PDF uploaded twice at once
    return { file: await File.findOne({ userId, sha256 }), reused: true };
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
    throw new HttpError(400, `A chat can use up to ${MAX_FILES_PER_CHAT} PDFs`);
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
  if (file.source === "uploaded") await removeVectors(userId, fileId);
  await deleteCloudFile(file.storagePath);
  await Thread.updateMany({ userId }, { $pull: { fileIds: fileId } });
  await File.deleteOne({ userId, fileId });
}
