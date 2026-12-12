import express from "express";
import {
  createThread,
  deleteThread,
  getThreadById,
  getThreads,
  renameThread,
} from "../controllers/threadController.js";

const router = express.Router();

router.get("/", getThreads);
router.post("/", createThread);
router.get("/:threadId", getThreadById);
router.patch("/:threadId", renameThread);
router.delete("/:threadId", deleteThread);

export default router;
