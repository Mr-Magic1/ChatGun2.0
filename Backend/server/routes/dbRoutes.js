import express from "express";
import * as db from "../controllers/dbController.js";

const router = express.Router();

router.get("/approvals", db.listApprovals);
router.get("/audit", db.getAuditLog);
router.post("/approvals/:approvalId/approve", db.approveWrite);
router.post("/approvals/:approvalId/retry", db.retryWrite);
router.post("/approvals/:approvalId/reject", db.rejectWrite);

export default router;
