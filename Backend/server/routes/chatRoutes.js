import express from "express";
import { sendChat, streamChat } from "../controllers/chatController.js";

const router = express.Router();

router.post("/", sendChat);
router.post("/stream", streamChat);

export default router;
