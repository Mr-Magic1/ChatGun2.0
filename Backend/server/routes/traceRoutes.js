import express from "express";
import * as trace from "../controllers/traceController.js";

const router = express.Router();

router.get("/", trace.listTraces);
router.get("/rollup", trace.getMonthlyRollup);

export default router;
