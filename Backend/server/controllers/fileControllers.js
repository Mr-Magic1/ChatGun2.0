import crypto from "crypto";
import path from "path";
import GeneratedFile from "../models/fileSchema.js";
import Thread from "../models/threadSchema.js";
import aiService from "../services/aiService.js";
import {
  deleteCloudFile,
  getCloudFileStream,
  uploadFileToCloud,
} from "../services/cloudStorage.js";
import { escapeRegex, formatFileRecord, sendError } from "../utils/helpers.js";

const PREVIEWABLE_TYPES = new Set([
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "mp4",
  "webm",
  "mov",
  "mp3",
  "wav",
  "ogg",
  "txt",
  "md",
  "csv",
  "json",
]);

async function streamCloudFile(req, res, { preview }) {
  const file = await GeneratedFile.findOne({ fileId: req.params.id }).lean();
  if (!file) {
    return res.status(404).json({ success: false, message: "File not found" });
  }

  if (preview && !PREVIEWABLE_TYPES.has(file.fileType.toLowerCase())) {
    return res.status(415).json({
      success: false,
      message: "Preview is not supported for this file type",
    });
  }

  const stream = await getCloudFileStream(file);
  if (!stream) {
    return res.status(404).json({ success: false, message: "Cloud file not found" });
  }

  const safeFilename = encodeURIComponent(file.filename);
  res.setHeader("Content-Type", file.mimeType || "application/octet-stream");
  res.setHeader(
    "Content-Disposition",
    preview
      ? "inline"
      : `attachment; filename="${safeFilename}"; filename*=UTF-8''${safeFilename}`
  );

  stream.on("error", (err) => {
    console.error("Cloud stream error:", err.message);
    if (!res.headersSent) {
      res.status(502).json({ success: false, message: "Failed to stream file from cloud storage" });
    } else {
      res.end();
    }
  });

  stream.pipe(res);
}

// POST /api/files/upload
export async function uploadFile(req, res) {
  const startedAt = Date.now();
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: "No file uploaded" });
    }

    const rawThread = req.body?.thread_id ?? req.body?.threadId;
    const threadId =
      typeof rawThread === "string" && rawThread.trim()
        ? rawThread.trim()
        : crypto.randomUUID();

    const filename = req.file.originalname || "uploaded_file";
    const ext = path.extname(filename).replace(/^\./, "").toLowerCase();
    const mimeType = req.file.mimetype || "application/octet-stream";
    const fileType = ext || mimeType.split("/")[1] || "bin";
    const fileId = crypto.randomUUID().replace(/-/g, "");

    // 1. Ensure thread exists in MongoDB
    const existingThread = await Thread.findOne({ threadId }).lean();
    if (!existingThread) {
      await Thread.create({
        threadId,
        title: filename.slice(0, 50),
        lastMessage: `Uploaded ${filename}`,
      });
    }

    // 2. Upload file to Cloudinary
    const { storagePath, cloudUrl } = await uploadFileToCloud({
      buffer: req.file.buffer,
      filename,
      mimeType,
      fileId,
    });

    // 3. Index content in Ai-services ChromaDB RAG
    let ragStats = { chunks_indexed: 0, extracted_chars: 0 };
    let ragError = null;
    try {
      const form = new FormData();
      form.append("file", new Blob([req.file.buffer], { type: mimeType }), filename);
      form.append("file_id", fileId);
      form.append("thread_id", threadId);
      form.append("file_type", fileType);

      const ragRes = await aiService.post("/rag/index", form, { timeout: 180000 });
      ragStats = {
        chunks_indexed: ragRes.data?.chunks_indexed || 0,
        extracted_chars: ragRes.data?.extracted_chars || 0,
      };
    } catch (err) {
      ragError = err.response?.data?.detail || err.message;
      console.warn("RAG indexing failed (file still uploaded):", ragError);
    }

    // 4. Save file metadata + Cloudinary link in MongoDB
    const saved = await GeneratedFile.create({
      fileId,
      threadId,
      filename,
      displayName: filename,
      fileType,
      mimeType,
      fileSize: req.file.size,
      source: "uploaded",
      ragIndexed: ragStats.chunks_indexed > 0,
      ragChunks: ragStats.chunks_indexed,
      storageProvider: "cloudinary",
      storagePath,
      cloudUrl,
    });

    return res.status(200).json({
      success: true,
      thread_id: threadId,
      file: formatFileRecord(saved),
      rag: {
        indexed: ragStats.chunks_indexed > 0,
        chunks_indexed: ragStats.chunks_indexed,
        extracted_chars: ragStats.extracted_chars,
        error: ragError,
      },
      debug_flow: {
        gateway_route: "POST /api/files/upload -> Cloudinary + POST /rag/index",
        duration_ms: Date.now() - startedAt,
        stores: [
          "Cloudinary: uploaded user asset",
          "MongoDB (ChatGun): generatedfiles collection",
          ...(ragStats.chunks_indexed > 0
            ? [`ChromaDB (chroma_db): indexed ${ragStats.chunks_indexed} chunks`]
            : []),
        ],
      },
    });
  } catch (err) {
    return sendError(res, "Upload File Error", err, "Unable to upload file");
  }
}

// GET /api/files
export async function getFiles(req, res) {
  try {
    const query = {};
    if (req.query.threadId) query.threadId = String(req.query.threadId).trim();
    if (req.query.source && ["generated", "uploaded"].includes(String(req.query.source))) {
      query.source = String(req.query.source);
    }
    if (req.query.fileType && req.query.fileType !== "all") {
      query.fileType = String(req.query.fileType).toLowerCase().trim();
    }
    const escaped = escapeRegex(req.query.search);
    if (escaped) {
      query.$or = [
        { filename: { $regex: escaped, $options: "i" } },
        { displayName: { $regex: escaped, $options: "i" } },
        { fileType: { $regex: escaped, $options: "i" } },
      ];
    }

    const docs = await GeneratedFile.find(query).sort({ createdAt: -1 }).lean();
    const files = docs.map(formatFileRecord);
    return res.status(200).json({ success: true, total_files: files.length, files });
  } catch (err) {
    return sendError(res, "Get Files Error", err, "Unable to fetch files");
  }
}

// GET /api/files/:id/preview
export const previewFile = async (req, res) => {
  try {
    await streamCloudFile(req, res, { preview: true });
  } catch (err) {
    return sendError(res, "Preview File Error", err, "Unable to preview file");
  }
};

// GET /api/files/:id/download
export const downloadFile = async (req, res) => {
  try {
    await streamCloudFile(req, res, { preview: false });
  } catch (err) {
    return sendError(res, "Download File Error", err, "Unable to download file");
  }
};

// DELETE /api/files/:id
export const deleteFile = async (req, res) => {
  try {
    const file = await GeneratedFile.findOne({ fileId: req.params.id }).lean();
    if (!file) {
      return res.status(404).json({ success: false, message: "File not found" });
    }

    await deleteCloudFile(file.storagePath);
    await GeneratedFile.deleteOne({ fileId: req.params.id });

    try {
      await aiService.delete(`/rag/file/${encodeURIComponent(req.params.id)}`, {
        timeout: 5000,
      });
    } catch (ragErr) {
      console.warn("RAG vector cleanup skipped:", ragErr.message);
    }

    return res.status(200).json({
      success: true,
      message: "File deleted successfully",
      file_id: req.params.id,
    });
  } catch (err) {
    return sendError(res, "Delete File Error", err, "Unable to delete file");
  }
};
