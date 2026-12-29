import express from "express";
import * as settings from "../controllers/settingsController.js";

const router = express.Router();

router.get("/diagnostics", settings.getDiagnostics);
router.get("/llm", settings.getLlmStatus);
router.get("/vault", settings.listVaultSecrets);
router.post("/vault", settings.saveVaultSecret);
router.delete("/vault/:keyName", settings.removeVaultSecret);

export default router;
