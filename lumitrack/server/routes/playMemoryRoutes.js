import { Router } from "express";
import {
  listRecentPlayEvents,
  recordPlayEvent,
} from "../services/playMemoryService.js";
import * as trackFeaturesRepo from "../db/repositories/trackFeaturesRepository.js";
import {
  enqueueFeatureAnalysis,
  getFeatureAnalysisQueueSize,
} from "../services/featureExtractionService.js";
import { getExplorationStatus } from "../services/recommendationService.js";

const router = Router();

/** Registra una señal de escucha (play finalizado, skip o quitar de cola). */
router.post("/play-events", (req, res) => {
  try {
    const body = req.body || {};
    const track = body.track || {
      videoId: body.videoId,
      title: body.title,
      artist: body.artist,
      artistId: body.artistId,
      genre: body.genre,
      duration: body.duration,
      durationMs: body.durationMs,
      thumbnail: body.thumbnail,
      thumbnailUrl: body.thumbnailUrl,
    };
    const result = recordPlayEvent({
      track,
      startedAt: body.startedAt,
      listenedMs: body.listenedMs,
      source: body.source,
      endedNaturally: body.endedNaturally,
      reason: body.reason,
    });
    res.status(201).json(result);
  } catch (err) {
    console.error(err);
    res.status(err.status || 500).json({ error: err.message });
  }
});

/** Últimos eventos (útil para comprobar Fase A). */
router.get("/play-events", (req, res) => {
  try {
    const limit = Number(req.query.limit) || 50;
    res.json({ results: listRecentPlayEvents(limit) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

/** Features musicales de una pista (Fase C). */
router.get("/track-features/:videoId", (req, res) => {
  try {
    const row = trackFeaturesRepo.getByVideoId(req.params.videoId);
    if (!row) {
      res.status(404).json({ error: "Sin features para este videoId" });
      return;
    }
    res.json({ features: row, queueSize: getFeatureAnalysisQueueSize() });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

/** Encola análisis diferido de una pista. */
router.post("/track-features/:videoId/analyze", (req, res) => {
  try {
    const queued = enqueueFeatureAnalysis(req.params.videoId);
    res.status(acceptedStatus(queued)).json({
      queued,
      queueSize: getFeatureAnalysisQueueSize(),
    });
  } catch (err) {
    console.error(err);
    res.status(err.status || 500).json({ error: err.message });
  }
});

function acceptedStatus(queued) {
  return queued ? 202 : 200;
}

/** Métricas internas y parámetros de exploración (Fase D). */
router.get("/recommendation/exploration", (_req, res) => {
  try {
    res.json(getExplorationStatus());
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message });
  }
});

export default router;
