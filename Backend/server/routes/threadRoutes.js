import express from "express";
import * as thread from "../controllers/threadController.js";

const router = express.Router();

router.get("/", thread.getThreads);
router.post("/", thread.createThread);
router.get("/:threadId", thread.getThreadById);
router.patch("/:threadId", thread.renameThread);
router.delete("/:threadId", thread.deleteThread);
router.post("/:threadId/files", thread.attachFiles);
router.delete("/:threadId/files/:fileId", thread.detachFile);

export default router;
