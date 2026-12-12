import GeneratedFile from "../models/fileSchema.js";
import { deleteCloudFile, getCloudFileStream } from "../services/cloudStorage.js";
import { escapeRegex, formatFileRecord, sendError } from "../utils/helpers.js";

const PREVIEWABLE_TYPES = new Set(["pdf", "png", "jpg", "jpeg", "webp"]);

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

// GET /api/files
export async function getFiles(req, res) {
  try {
    const query = {};
    if (req.query.threadId) query.threadId = String(req.query.threadId).trim();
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
    return res.status(200).json({
      success: true,
      message: "File deleted successfully",
      file_id: req.params.id,
    });
  } catch (err) {
    return sendError(res, "Delete File Error", err, "Unable to delete file");
  }
};
