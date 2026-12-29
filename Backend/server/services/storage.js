import fs from "fs";
import fsp from "fs/promises";
import path from "path";
import { Readable } from "stream";
import { fileURLToPath } from "url";
import axios from "axios";
import { configureCloudinary } from "../config/cloudinary.js";

const DEFAULT_LOCAL_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "uploads"
);

export function getStorageProvider() {
  const provider = (process.env.STORAGE_PROVIDER || "cloudinary").trim().toLowerCase();
  if (provider === "local" || provider === "local_disk") return "local_disk";
  if (provider === "s3" || provider === "minio" || provider === "s3_minio") return "s3_minio";
  return "cloudinary";
}

function getLocalStorageRoot() {
  const configured = (process.env.LOCAL_STORAGE_DIR || "").trim();
  return configured ? path.resolve(configured) : DEFAULT_LOCAL_DIR;
}

function resolveSafeLocalPath(relativePath) {
  const root = getLocalStorageRoot();
  const full = path.resolve(root, relativePath);
  const relative = path.relative(root, full);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Invalid local storage path");
  }
  return full;
}

function sanitizeFilename(filename) {
  return (filename || "file").replace(/[^a-zA-Z0-9._-]/g, "_");
}

function resolveResourceType(mimeType) {
  const mime = (mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/") || mime.startsWith("audio/")) return "video";
  return "raw";
}

function buildPublicId(fileId, filename, resourceType) {
  const safeName = sanitizeFilename(filename);
  const cleanName = resourceType === "raw" ? safeName : safeName.replace(/\.[^.]+$/, "");
  return `chatgun/generated/${fileId}/${cleanName}`;
}

function parseByteRange(rangeHeader, totalSize) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader || "").trim());
  if (!match) return { invalid: true };
  const [, rawStart, rawEnd] = match;
  if (rawStart === "" && rawEnd === "") return { invalid: true };

  let start;
  let end;
  if (rawStart === "") {
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd === "" ? totalSize - 1 : Number.parseInt(rawEnd, 10);
  }

  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    start >= totalSize ||
    end < start
  ) {
    return { invalid: true };
  }
  return { start, end: Math.min(end, totalSize - 1) };
}

async function uploadToLocalDisk({ buffer, filename, fileId }) {
  const safeName = sanitizeFilename(filename);
  const relPath = path.join(fileId, safeName);
  const fullPath = resolveSafeLocalPath(relPath);
  await fsp.mkdir(path.dirname(fullPath), { recursive: true });
  await fsp.writeFile(fullPath, buffer);
  return {
    storagePath: `local:${relPath.replace(/\\/g, "/")}`,
    cloudUrl: "",
  };
}

async function uploadToCloudinary({ buffer, filename, mimeType, fileId }) {
  const cloudinary = configureCloudinary();
  const resourceType = resolveResourceType(mimeType);
  const publicId = buildPublicId(fileId, filename, resourceType);

  const result = await new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        public_id: publicId,
        resource_type: resourceType,
        overwrite: true,
      },
      (err, res) => {
        if (err) reject(err);
        else resolve(res);
      }
    );
    Readable.from(buffer).pipe(uploadStream);
  });

  return {
    storagePath: `${resourceType}:${result.public_id}`,
    cloudUrl: result.secure_url,
  };
}

export async function uploadFileToCloud({ buffer, filename, mimeType, fileId }) {
  const provider = getStorageProvider();
  if (provider === "local_disk") {
    return uploadToLocalDisk({ buffer, filename, fileId });
  }
  if (provider === "s3_minio") {
    throw new Error(
      "STORAGE_PROVIDER=s3_minio is not configured yet. Use STORAGE_PROVIDER=cloudinary or STORAGE_PROVIDER=local_disk."
    );
  }
  return uploadToCloudinary({ buffer, filename, mimeType, fileId });
}

export async function getFileStreamResponse(file, rangeHeader = null) {
  if (!file) return null;

  if (String(file.storagePath || "").startsWith("local:")) {
    const relPath = file.storagePath.slice("local:".length);
    const fullPath = resolveSafeLocalPath(relPath);
    let stat;
    try {
      stat = await fsp.stat(fullPath);
    } catch (err) {
      if (err.code === "ENOENT") return null;
      throw err;
    }

    if (rangeHeader) {
      const parsed = parseByteRange(rangeHeader, stat.size);
      if (parsed.invalid) {
        return {
          status: 416,
          stream: null,
          headers: { "Content-Range": `bytes */${stat.size}` },
        };
      }
      const chunkLength = parsed.end - parsed.start + 1;
      return {
        status: 206,
        stream: fs.createReadStream(fullPath, { start: parsed.start, end: parsed.end }),
        headers: {
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes ${parsed.start}-${parsed.end}/${stat.size}`,
          "Content-Length": String(chunkLength),
        },
      };
    }

    return {
      status: 200,
      stream: fs.createReadStream(fullPath),
      headers: {
        "Accept-Ranges": "bytes",
        "Content-Length": String(stat.size),
      },
    };
  }

  if (!file.cloudUrl) return null;

  let response = await axios.get(file.cloudUrl, {
    responseType: "stream",
    timeout: 60000,
    headers: rangeHeader ? { Range: rangeHeader } : undefined,
    validateStatus: (status) =>
      (status >= 200 && status < 300) ||
      status === 401 ||
      status === 403 ||
      status === 404 ||
      status === 416,
  });

  // Fallback to a signed Cloudinary download URL if unsigned raw/PDF delivery returns 401/403
  if ((response.status === 401 || response.status === 403) && String(file.storagePath || "").includes(":")) {
    response.data?.destroy?.();
    try {
      const cloudinary = configureCloudinary();
      const sepIndex = file.storagePath.indexOf(":");
      const resourceType = file.storagePath.slice(0, sepIndex) || "raw";
      const publicId = file.storagePath.slice(sepIndex + 1);
      const ext = path.extname(file.filename || "").replace(/^\./, "") || file.fileType || "";
      const signedUrl = cloudinary.utils.private_download_url(publicId, ext, {
        resource_type: resourceType,
        type: "upload",
        expires_at: Math.floor(Date.now() / 1000) + 300,
      });
      response = await axios.get(signedUrl, {
        responseType: "stream",
        timeout: 60000,
        headers: rangeHeader ? { Range: rangeHeader } : undefined,
        validateStatus: (status) =>
          (status >= 200 && status < 300) || status === 404 || status === 416,
      });
    } catch (signErr) {
      const err = new Error(`Storage provider denied access to file (${response.status}).`);
      err.status = 502;
      console.error("Signed Cloudinary fallback failed:", signErr.message);
      throw err;
    }
  }

  if (response.status === 401 || response.status === 403) {
    response.data?.destroy?.();
    const err = new Error(`Storage provider denied access to file (${response.status}).`);
    err.status = 502;
    throw err;
  }

  if (response.status === 404) {
    response.data?.destroy?.();
    return null;
  }

  const forwardedHeaders = { "Accept-Ranges": response.headers["accept-ranges"] || "bytes" };
  if (response.headers["content-range"]) {
    forwardedHeaders["Content-Range"] = response.headers["content-range"];
  }
  if (response.headers["content-length"]) {
    forwardedHeaders["Content-Length"] = response.headers["content-length"];
  }

  if (response.status === 416) {
    response.data?.destroy?.();
    return { status: 416, stream: null, headers: forwardedHeaders };
  }

  return {
    status: response.status,
    stream: response.data,
    headers: forwardedHeaders,
  };
}

export async function getCloudFileStream(file) {
  const result = await getFileStreamResponse(file);
  return result?.stream || null;
}

export async function deleteCloudFile(storagePath) {
  if (!storagePath) return;

  if (storagePath.startsWith("local:")) {
    const relPath = storagePath.slice("local:".length);
    const fullPath = resolveSafeLocalPath(relPath);
    try {
      await fsp.unlink(fullPath);
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
    try {
      await fsp.rmdir(path.dirname(fullPath));
    } catch {
      // ignore if directory is non-empty or already removed
    }
    return;
  }

  const cloudinary = configureCloudinary();
  const sepIndex = storagePath.indexOf(":");
  const resourceType = sepIndex > 0 ? storagePath.slice(0, sepIndex) : "raw";
  const publicId = sepIndex > 0 ? storagePath.slice(sepIndex + 1) : storagePath;

  await cloudinary.uploader.destroy(publicId, {
    resource_type: resourceType,
    invalidate: true,
  });
}
