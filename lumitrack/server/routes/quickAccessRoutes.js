import { Router } from "express";
import { prefetch } from "../services/directUrlService.js";
import {
  getQuickAccess,
  recordCollectionPlay,
} from "../services/quickAccessService.js";

const router = Router();

/** Contenido del modal de acceso rápido (canciones, artistas, álbumes, etc.). */
router.get("/quick-access", async (req, res) => {
  try {
    const data = await getQuickAccess({ refresh: req.query.refresh === "1" });
    res.json(data);
    // Adelanta las URLs de lo que el modal muestra sin "ver más".
    const { recommendedTracks, topTracks, videos } = data.sections;
    const visible = [
      ...recommendedTracks.slice(0, 5),
      ...topTracks.slice(0, 5),
      ...videos.slice(0, 5),
    ].map((track) => track.videoId);
    if (visible.length) prefetch(visible);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

/** Registra que se reprodujo una playlist o un álbum. */
router.post("/collection-plays", (req, res) => {
  try {
    const body = req.body || {};
    recordCollectionPlay({
      type: body.type,
      id: body.id,
      title: body.title,
      creator: body.creator,
      thumbnail: body.thumbnail,
    });
    res.status(201).json({ ok: true });
  } catch (err) {
    if (!err.status) console.error(err);
    res.status(err.status || 500).json({ error: err.message });
  }
});

export default router;
