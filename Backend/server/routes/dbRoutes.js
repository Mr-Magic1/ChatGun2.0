import express from "express";
import * as db from "../controllers/dbController.js";

const router = express.Router();

router.get("/approvals", db.listApprovals);
router.post("/approvals/bulk-reject", db.bulkRejectWrites);
router.get("/approvals/:approvalId/diff", db.getApprovalDiff);
router.post("/approvals/:approvalId/approve", db.approveWrite);
router.post("/approvals/:approvalId/retry", db.retryWrite);
router.post("/approvals/:approvalId/reject", db.rejectWrite);
router.post("/approvals/:approvalId/rollback", db.rollbackWrite);

router.get("/policies", db.listPolicies);
router.post("/policies", db.upsertPolicy);
router.delete("/policies/:policyId", db.removePolicy);

router.get("/audit", db.getAuditLog);
router.get("/audit/export", db.exportAudit);

router.get("/profiles", db.listProfiles);
router.post("/profiles", db.createProfile);
router.patch("/profiles/:profileId", db.updateProfile);
router.delete("/profiles/:profileId", db.deleteProfile);
router.post("/profiles/:profileId/test", db.testProfile);
router.post("/profiles/:profileId/unlock", db.unlockProfile);
router.post("/profiles/:profileId/lock", db.lockProfile);

export default router;
