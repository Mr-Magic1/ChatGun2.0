import express from "express";
import * as memory from "../controllers/memoryController.js";

const router = express.Router();

router.get("/", memory.list);
router.post("/", memory.create);
router.get("/settings", memory.getSettings);
router.patch("/settings", memory.updateSettings);
router.post("/export", memory.exportAll);
router.post("/import", memory.importMany);
router.post("/clear", memory.clear);
router.patch("/:memoryId", memory.update);
router.delete("/:memoryId", memory.remove);

export default router;
