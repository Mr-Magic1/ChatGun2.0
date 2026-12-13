import express from "express";
import * as file from "../controllers/fileController.js";
import { uploadPdfFile } from "../middleware/upload.js";

const router = express.Router();

router.get("/", file.listLibrary);
router.post("/upload", uploadPdfFile, file.uploadFile);
router.get("/:id/preview", file.previewFile);
router.get("/:id/download", file.downloadFile);
router.delete("/:id", file.deleteFile);

export default router;
