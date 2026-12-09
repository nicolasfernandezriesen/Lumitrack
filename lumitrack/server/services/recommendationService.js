// Fase B+C+D: ranking local, similitud musical y exploración controlada.
import * as playEventsRepo from "../db/repositories/playEventsRepository.js";
import * as trackFeaturesRepo from "../db/repositories/trackFeaturesRepository.js";
import { getRelatedTracks } from "./searchService.js";
import { enqueueFeatureAnalysis } from "./featureExtractionService.js";
import {
  EXPLORATION_DEFAULTS,
  blendAffinityMaps,
  computeExplorationMetrics,
  explorationParamsFromMetrics,
  sampleExploredRanking,
} from "./explorationService.js";

const CANDIDATE_FETCH_LIMIT = 40;

function normalizeArtist(value) {
  return typeof value === "string" && value.trim()
    ? value.trim().toLowerCase()
    : "";
}

function normalizeGenre(value) {
  return typeof value === "string" && value.trim()
    ? value.trim().toLowerCase()
    : "";
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Distancia 0..1 entre dos vectores de features (menor = más parecido).
 * @param {object | null} left
 * @param {object | null} right
 */
export function featureDistance(left, right) {
  if (!left || !right) return null;

  const dims = [
    {
      key: "bpm",
      weight: 0.25,
      normalize: (value) => clamp(((Number(value) || 120) - 60) / 120, 0, 1),
    },
    { key: "energy", weight: 0.25, normalize: (value) => clamp(Number(value) || 0, 0, 1) },
    { key: "bass", weight: 0.2, normalize: (value) => clamp(Number(value) || 0, 0, 1) },
    { key: "mids", weight: 0.15, normalize: (value) => clamp(Number(value) || 0, 0, 1) },
    { key: "treble", weight: 0.15, normalize: (value) => clamp(Number(value) || 0, 0, 1) },
  ];

  let weighted = 0;
  let totalWeight = 0;
  for (const dim of dims) {
    const a = left[dim.key];
    const b = right[dim.key];
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    const delta = dim.normalize(a) - dim.normalize(b);
    weighted += dim.weight * delta * delta;
    totalWeight += dim.weight;
  }

  if (!totalWeight) return null;
  return Math.sqrt(weighted / totalWeight);
}

/**
 * @param {object | null} left
 * @param {object | null} right
 * @param {number} [weight]
 */
export function similarityBoostFromFeatures(left, right, weight = 0.55) {
  const distance = featureDistance(left, right);
  if (distance == null) return 0;
  return (1 - distance) * weight;
}

function emptyAffinity() {
  return {
    artists: new Map(),
    artistIds: new Map(),
    genres: new Map(),
  };
}

/**
 * Fusiona afinidad corto/largo plazo según shortTermBlend.
 */
export function blendAffinities(shortAffinity, longAffinity, shortTermBlend) {
  const short = shortAffinity || emptyAffinity();
  const long = longAffinity || emptyAffinity();
  return {
    artists: blendAffinityMaps(short.artists, long.artists, shortTermBlend),
    artistIds: blendAffinityMaps(short.artistIds, long.artistIds, shortTermBlend),
    genres: blendAffinityMaps(short.genres, long.genres, shortTermBlend),
  };
}

/**
 * Puntúa un candidato contra el seed, preferencias y features musicales.
 */
export function scoreCandidate(
  track,
  seed,
  affinity,
  ytmIndex,
  ytmTotal,
  {
    seedFeatures = null,
    candidateFeatures = null,
    userProfile = null,
  } = {},
) {
  const ytmScore =
    ytmTotal > 0 ? ((ytmTotal - ytmIndex) / ytmTotal) * 0.35 : 0;

  const artistKey = normalizeArtist(track.artist);
  const seedArtist = normalizeArtist(seed?.artist);
  const sameArtist = Boolean(artistKey && seedArtist && artistKey === seedArtist);
  const seedArtistBoost = sameArtist ? 0.3 : 0;

  let artistBoost = 0;
  if (track.artistId && affinity.artistIds.has(track.artistId)) {
    artistBoost += clamp(affinity.artistIds.get(track.artistId) * 0.12, -0.8, 1.2);
  }
  if (artistKey && affinity.artists.has(artistKey)) {
    artistBoost += clamp(affinity.artists.get(artistKey) * 0.1, -0.8, 1.2);
  }
  artistBoost = clamp(artistBoost, -1, 1.5);

  const genreKey = normalizeGenre(track.genre);
  const seedGenre = normalizeGenre(seed?.genre);
  let genreBoost = 0;
  if (genreKey && affinity.genres.has(genreKey)) {
    genreBoost += clamp(affinity.genres.get(genreKey) * 0.08, -0.5, 0.8);
  }
  if (genreKey && seedGenre && genreKey === seedGenre) {
    genreBoost += 0.15;
  }
  genreBoost = clamp(genreBoost, -0.6, 1);

  const seedMusicBoost = similarityBoostFromFeatures(
    seedFeatures,
    candidateFeatures,
    0.55,
  );
  const profileMusicBoost = similarityBoostFromFeatures(
    userProfile,
    candidateFeatures,
    0.35,
  );

  return {
    score:
      ytmScore +
      seedArtistBoost +
      artistBoost +
      genreBoost +
      seedMusicBoost +
      profileMusicBoost,
    breakdown: {
      ytmScore,
      seedArtistBoost,
      artistBoost,
      genreBoost,
      seedMusicBoost,
      profileMusicBoost,
    },
  };
}

/** Snapshot de métricas + parámetros de exploración actuales. */
export function getExplorationStatus() {
  const events = playEventsRepo.listRecentForExploration(
    EXPLORATION_DEFAULTS.recentWindow,
  );
  const metrics = computeExplorationMetrics(events);
  const params = explorationParamsFromMetrics(metrics);
  return { metrics, params };
}

/**
 * Reordena candidatos con score local + muestreo exploratorio (Fase D).
 * @param {object[]} candidates
 * @param {object} seed
 * @param {string[]} excludeIds
 * @param {{ limit?: number, random?: () => number }} [options]
 */
export function rankCandidates(
  candidates,
  seed,
  excludeIds = [],
  { limit = candidates?.length || 20, random = Math.random } = {},
) {
  const exclude = new Set(
    (excludeIds || []).filter((id) => typeof id === "string" && id),
  );
  if (seed?.videoId) exclude.add(seed.videoId);

  let shortAffinity = emptyAffinity();
  let longAffinity = emptyAffinity();
  let exploration = {
    metrics: computeExplorationMetrics([]),
    params: explorationParamsFromMetrics(computeExplorationMetrics([])),
  };

  try {
    const ctx = playEventsRepo.getRecommendationContext({
      shortLimit: 25,
      longLimit: 400,
      explorationLimit: EXPLORATION_DEFAULTS.recentWindow,
    });
    shortAffinity = ctx.short;
    longAffinity = ctx.long;
    const metrics = computeExplorationMetrics(ctx.explorationEvents);
    exploration = {
      metrics,
      params: explorationParamsFromMetrics(metrics),
    };
  } catch (err) {
    console.warn("Preferencias/exploración no disponibles:", err.message || err);
  }

  const affinity = blendAffinities(
    shortAffinity,
    longAffinity,
    exploration.params.shortTermBlend,
  );

  let seedFeatures = null;
  let userProfile = null;
  /** @type {Map<string, object>} */
  let featuresById = new Map();
  try {
    if (seed?.videoId) {
      seedFeatures = trackFeaturesRepo.getByVideoId(seed.videoId);
      if (seedFeatures?.status !== "ready") {
        seedFeatures = null;
        enqueueFeatureAnalysis(seed.videoId);
      }
    }
    userProfile = trackFeaturesRepo.getUserFeatureProfile();
    const candidateIds = candidates
      .map((track) => track?.videoId)
      .filter(Boolean);
    featuresById = trackFeaturesRepo.getMany(candidateIds);
    let enqueued = 0;
    for (const id of candidateIds) {
      if (featuresById.has(id)) continue;
      if (enqueued >= 5) break;
      if (enqueueFeatureAnalysis(id)) enqueued += 1;
    }
  } catch (err) {
    console.warn("Features musicales no disponibles:", err.message || err);
  }

  const scored = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const track = candidates[index];
    if (!track?.videoId || exclude.has(track.videoId)) continue;
    const candidateFeatures = featuresById.get(track.videoId) || null;
    const { score, breakdown } = scoreCandidate(
      track,
      seed,
      affinity,
      index,
      candidates.length,
      { seedFeatures, candidateFeatures, userProfile },
    );
    scored.push({
      ...track,
      recommendationScore: Number(score.toFixed(4)),
      recommendation: {
        ...breakdown,
        shortTermBlend: exploration.params.shortTermBlend,
      },
    });
  }

  // Orden greedy de referencia (desempate estable).
  scored.sort((left, right) => {
    const scoreDiff = right.recommendationScore - left.recommendationScore;
    if (Math.abs(scoreDiff) > 0.0001) return scoreDiff;
    return String(left.videoId).localeCompare(String(right.videoId));
  });

  if (!scored.length) return [];

  const explored = sampleExploredRanking(scored, limit, {
    epsilon: exploration.params.epsilon,
    temperature: exploration.params.temperature,
    random,
  });

  return explored.map((track) => ({
    ...track,
    source: "recommender",
    recommendation: {
      ...(track.recommendation || {}),
      explorationPick: track.explorationPick || "softmax",
      epsilon: exploration.params.epsilon,
      temperature: exploration.params.temperature,
    },
  }));
}

/**
 * Obtiene relacionadas, las puntúa/explora localmente y degrada a Up Next si falla.
 * @param {string} videoId
 * @param {{ limit?: number, excludeIds?: string[], seed?: object }} options
 */
export async function getRecommendedTracks(
  videoId,
  { limit = 20, excludeIds = [], seed = null } = {},
) {
  const fetchLimit = Math.max(limit, CANDIDATE_FETCH_LIMIT);
  const candidates = await getRelatedTracks(videoId, {
    limit: fetchLimit,
    excludeIds,
  });

  if (!candidates.length) return [];

  try {
    const ranked = rankCandidates(candidates, seed || { videoId }, excludeIds, {
      limit,
    });
    if (!ranked.length) {
      return candidates
        .filter((track) => !excludeIds.includes(track.videoId))
        .slice(0, limit);
    }
    return ranked.map((track) => {
      const {
        recommendationScore: _score,
        recommendation: _breakdown,
        explorationPick: _pick,
        ...publicTrack
      } = track;
      return publicTrack;
    });
  } catch (err) {
    console.error(
      "Ranking/exploración local falló, degradando a Up Next:",
      err.message || err,
    );
    return candidates.slice(0, limit);
  }
}
