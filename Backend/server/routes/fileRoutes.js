import express from "express";
import multer from "multer";
import {
  deleteFile,
  downloadFile,
  getFiles,
  previewFile,
  uploadFile,
} from "../controllers/fileControllers.js";

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB max
});

router.get("/", getFiles);
router.post("/upload", upload.single("file"), uploadFile);
router.get("/:id/preview", previewFile);
router.get("/:id/download", downloadFile);
router.delete("/:id", deleteFile);

export default router;
