import express from "express";
import * as dashboard from "../controllers/dashboardController.js";

const router = express.Router();

router.get("/", dashboard.list);
router.post("/", dashboard.create);
router.post("/:widgetId/refresh", dashboard.refresh);
router.delete("/:widgetId", dashboard.remove);

export default router;
