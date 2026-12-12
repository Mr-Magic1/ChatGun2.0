import { Readable } from "stream";
import axios from "axios";
import { configureCloudinary } from "../config/cloudinary.js";

function resolveResourceType(mimeType) {
  const mime = (mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/") || mime.startsWith("audio/")) return "video";
  return "raw";
}

function buildPublicId(fileId, filename, resourceType) {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  const cleanName = resourceType === "raw" ? safeName : safeName.replace(/\.[^.]+$/, "");
  return `chatgun/generated/${fileId}/${cleanName}`;
}

export async function uploadFileToCloud({ buffer, filename, mimeType, fileId }) {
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

export async function getCloudFileStream(file) {
  if (!file?.cloudUrl) return null;
  try {
    const response = await axios.get(file.cloudUrl, {
      responseType: "stream",
      timeout: 60000,
    });
    return response.data;
  } catch (err) {
    if (err.response?.status === 404) return null;
    throw err;
  }
}

export async function deleteCloudFile(storagePath) {
  if (!storagePath) return;
  const cloudinary = configureCloudinary();
  const sepIndex = storagePath.indexOf(":");
  const resourceType = sepIndex > 0 ? storagePath.slice(0, sepIndex) : "raw";
  const publicId = sepIndex > 0 ? storagePath.slice(sepIndex + 1) : storagePath;

  await cloudinary.uploader.destroy(publicId, {
    resource_type: resourceType,
    invalidate: true,
  });
}
