import express from "express";
import { resumePlan, streamChat } from "../controllers/chatController.js";

const router = express.Router();

router.post("/stream", streamChat);
router.post("/plan/resume", resumePlan);

export default router;
