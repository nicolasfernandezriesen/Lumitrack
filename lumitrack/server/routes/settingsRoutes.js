import { Router } from "express";
import { PRESETS } from "../services/performancePresets.js";
import {
  applyProfile,
  getSettings,
  updateSetting,
} from "../services/settingsService.js";

const router = Router();

router.get("/settings", (_req, res) => {
  res.json({ settings: getSettings() });
});

// Rutas estáticas antes de /settings/:key para que Express no las capture como key.
router.get("/settings/presets", (_req, res) => {
  res.json({ presets: PRESETS });
});

router.post("/settings/profile", (req, res) => {
  try {
    const settings = applyProfile(req.body?.profile, "user");
    res.json({ settings });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

router.put("/settings/:key", (req, res) => {
  try {
    const value = updateSetting(req.params.key, req.body?.value);
    res.json({ key: req.params.key, value });
  } catch (err) {
    res.status(err.status || 500).json({ error: err.message });
  }
});

export default router;
