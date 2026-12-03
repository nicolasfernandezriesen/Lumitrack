import { Router } from "express";
import { readFile } from "node:fs/promises";
import {
  coverFile,
  downloadSong,
  hasCover,
  listDownloads,
  removeDownload,
  sniffImageType,
} from "../services/downloadService.js";
import { VIDEO_ID_RE } from "../infrastructure/youtubeAudio.js";

const router = Router();

/** Canciones descargadas ("Tu biblioteca"), la más reciente primero. */
router.get("/downloads", async (_req, res) => {
  try {
    const items = await listDownloads();
    res.json({ items, total: items.length });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "No se pudo leer la biblioteca." });
  }
});

/**
 * Descarga una canción con sus metadatos. Responde al terminar:
 * 201 si se descargó, 200 si ya estaba en la biblioteca.
 */
router.post("/downloads", async (req, res) => {
  try {
    const track = req.body?.track;
    if (!track || typeof track !== "object") {
      res.status(400).json({ error: "Falta la canción a descargar." });
      return;
    }
    const { status, item } = await downloadSong(track);
    res.status(status === "downloaded" ? 201 : 200).json({ status, item });
  } catch (err) {
    if (!err.status) console.error(err);
    res
      .status(err.status || 500)
      .json({ error: err.message || "No se pudo descargar la canción." });
  }
});

/** Quita la descarga de una canción (borra el archivo del dispositivo). */
router.delete("/downloads/:videoId", async (req, res) => {
  try {
    const { removed, deferred } = await removeDownload(req.params.videoId);
    if (!removed) {
      res.status(404).json({ error: "La canción no está descargada." });
      return;
    }
    // `deferred`: está sonando; el archivo se borra cuando termine de sonar.
    res.json({ removed: true, deferred });
  } catch (err) {
    if (!err.status) console.error(err);
    res
      .status(err.status || 500)
      .json({ error: err.message || "No se pudo quitar la descarga." });
  }
});

/** Portada guardada de una canción descargada. */
router.get("/downloads/:videoId/cover", async (req, res) => {
  const { videoId } = req.params;
  if (!VIDEO_ID_RE.test(videoId) || !hasCover(videoId)) {
    res.status(404).end();
    return;
  }
  try {
    const buffer = await readFile(coverFile(videoId));
    const type = sniffImageType(buffer);
    if (!type) {
      res.status(404).end();
      return;
    }
    res.setHeader("Content-Type", type);
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.end(buffer);
  } catch {
    res.status(404).end();
  }
});

export default router;
