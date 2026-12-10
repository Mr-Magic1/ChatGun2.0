
import express from "express";

import {getFiles,previewFile,downloadFile,deleteFile} from "../controllers/fileControllers.js";

const router = express.Router();

router.get("/", getFiles);
router.get("/:id/preview", previewFile);
router.get("/:id/download", downloadFile);
router.delete("/:id", deleteFile);

export default router;
