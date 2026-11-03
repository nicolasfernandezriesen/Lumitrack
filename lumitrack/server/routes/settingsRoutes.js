import { Router } from "express";
import { getSettings, updateSetting } from "../services/settingsService.js";

const router = Router();

router.get("/settings", (_req, res) => {
  res.json({ settings: getSettings() });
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
