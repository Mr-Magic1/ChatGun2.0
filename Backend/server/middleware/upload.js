import multer from "multer";

export const uploadRagFile = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
}).single("file");

export const uploadPdfFile = uploadRagFile;
