import { Router } from "express";
import { resetAlgorithm } from "../services/algorithmResetService.js";

const router = Router();

/**
 * Elimina todo el historial/features del algoritmo (irreversible).
 * Exige `{ "confirm": true }` en JSON: además de evitar borrados accidentales,
 * fuerza un preflight CORS y bloquea formularios de otras páginas hacia localhost.
 */
router.post("/algorithm/reset", (req, res) => {
  if (req.body?.confirm !== true) {
    res.status(400).json({ error: "Falta la confirmación del reinicio." });
    return;
  }
  try {
    res.json({ ok: true, deleted: resetAlgorithm() });
  } catch (err) {
    console.error("[algorithm] No se pudo reiniciar:", err);
    res.status(err.status || 500).json({ error: err.message });
  }
});

export default router;
