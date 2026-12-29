import express from "express";
import * as mcp from "../controllers/mcpRegistryController.js";

const router = express.Router();

router.get("/servers", mcp.list);
router.post("/servers", mcp.create);
router.patch("/servers/:serverId", mcp.update);
router.delete("/servers/:serverId", mcp.remove);
router.post("/servers/:serverId/ping", mcp.ping);
router.post("/servers/:serverId/restart", mcp.restart);
router.get("/servers/:serverId/tools", mcp.tools);
router.get("/servers/:serverId/audit", mcp.audit);

export default router;
