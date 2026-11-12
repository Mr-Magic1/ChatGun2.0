import express from "express";
import aiService from "../services/aiService.js";

const router = express.Router();

router.get("/health", async (req, res) => {
    try {
        const response = await aiService.get("/");

        return res.status(200).json(response.data);

    } catch (err) {
        console.error("AI Service Error:", {
            status: err.response?.status,
            data: err.response?.data,
            message: err.message
        });

        return res.status(503).json({
            status: "error",
            message: "AI service unavailable",
            error: err.response?.data || err.message
        });
    }
});

export default router;