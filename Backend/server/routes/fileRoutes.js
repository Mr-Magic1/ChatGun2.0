import express from "express";
import * as file from "../controllers/fileController.js";
import { uploadRagFile } from "../middleware/upload.js";

const router = express.Router();

router.get("/", file.listLibrary);
router.post("/upload", uploadRagFile, file.uploadFile);
router.post("/tables/query", file.queryTables);
router.get("/:id/chunks", file.listChunks);
router.get("/:id/lineage", file.getLineage);
router.post("/:id/reindex", file.reindex);
router.get("/:id/preview", file.previewFile);
router.get("/:id/download", file.downloadFile);
router.delete("/:id", file.deleteFile);

export default router;
