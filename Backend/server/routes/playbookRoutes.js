import express from "express";
import * as ctrl from "../controllers/playbookController.js";

const router = express.Router();

router.get("/", ctrl.listPlaybooks);
router.post("/", ctrl.createPlaybook);
router.get("/:playbookId", ctrl.getPlaybook);
router.patch("/:playbookId", ctrl.updatePlaybook);
router.delete("/:playbookId", ctrl.deletePlaybook);
router.post("/:playbookId/runs", ctrl.startRun);
router.patch("/:playbookId/runs/:runId", ctrl.updateRun);

export default router;
