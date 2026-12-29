import express from "express";
import * as ctrl from "../controllers/scheduleController.js";

const router = express.Router();

router.get("/", ctrl.listSchedules);
router.post("/", ctrl.createSchedule);
router.patch("/:scheduleId", ctrl.updateSchedule);
router.delete("/:scheduleId", ctrl.deleteSchedule);
router.post("/:scheduleId/run", ctrl.runNow);

export default router;
