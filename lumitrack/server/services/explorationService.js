// Fase D: exploración controlada (epsilon / temperature) + métricas internas.

export const EXPLORATION_DEFAULTS = Object.freeze({
  baseEpsilon: 0.12,
  minEpsilon: 0.05,
  maxEpsilon: 0.4,
  baseTemperature: 0.45,
  minTemperature: 0.25,
  maxTemperature: 1.1,
  /** Peso del corto plazo en el blend de afinidad (0..1). */
  baseShortTermBlend: 0.45,
  minShortTermBlend: 0.25,
  maxShortTermBlend: 0.7,
  recentWindow: 40,
});

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Métricas simples sobre eventos recientes.
 * @param {Array<{ signal?: string, artist?: string, source?: string }>} events
 */
export function computeExplorationMetrics(events = []) {
  const usable = (events || []).filter(
    (event) => event && event.signal && event.signal !== "neutral",
  );

  let positive = 0;
  let negative = 0;
  let softNegative = 0;
  let recommenderPlays = 0;
  let recommenderSkips = 0;
  const artists = new Set();

  for (const event of usable) {
    if (event.signal === "positive") positive += 1;
    else if (event.signal === "negative") negative += 1;
    else if (event.signal === "soft_negative") softNegative += 1;

    if (typeof event.artist === "string" && event.artist.trim()) {
      artists.add(event.artist.trim().toLowerCase());
    }

    if (event.source === "recommender" || event.source === "related_ytm") {
      recommenderPlays += 1;
      if (event.signal === "negative" || event.signal === "soft_negative") {
        recommenderSkips += 1;
      }
    }
  }

  const decided = positive + negative + softNegative;
  const skipRate = decided > 0 ? (negative + softNegative * 0.5) / decided : 0;
  const diversity =
    usable.length > 0 ? artists.size / Math.max(1, usable.length) : 1;
  const recommenderSkipRate =
    recommenderPlays > 0 ? recommenderSkips / recommenderPlays : skipRate;

  return {
    sampleSize: usable.length,
    positive,
    negative,
    softNegative,
    skipRate: Number(skipRate.toFixed(4)),
    diversity: Number(diversity.toFixed(4)),
    recommenderSkipRate: Number(recommenderSkipRate.toFixed(4)),
    uniqueArtists: artists.size,
  };
}

/**
 * Traduce métricas → parámetros de exploración.
 * Más skips / menos diversidad ⇒ más exploración.
 * @param {ReturnType<typeof computeExplorationMetrics>} metrics
 * @param {typeof EXPLORATION_DEFAULTS} [defaults]
 */
export function explorationParamsFromMetrics(
  metrics,
  defaults = EXPLORATION_DEFAULTS,
) {
  const skip = Number(metrics?.skipRate) || 0;
  const diversity = Number.isFinite(metrics?.diversity)
    ? metrics.diversity
    : 1;
  const recoSkip = Number.isFinite(metrics?.recommenderSkipRate)
    ? metrics.recommenderSkipRate
    : skip;

  // skip alto → subir epsilon/temperature; diversidad baja → igual.
  const skipPressure = clamp((Math.max(skip, recoSkip) - 0.2) / 0.5, 0, 1);
  const diversityPressure = clamp((0.55 - diversity) / 0.55, 0, 1);
  const explorePressure = clamp(skipPressure * 0.65 + diversityPressure * 0.35, 0, 1);

  const epsilon = clamp(
    defaults.baseEpsilon + explorePressure * (defaults.maxEpsilon - defaults.baseEpsilon),
    defaults.minEpsilon,
    defaults.maxEpsilon,
  );
  const temperature = clamp(
    defaults.baseTemperature +
      explorePressure * (defaults.maxTemperature - defaults.baseTemperature),
    defaults.minTemperature,
    defaults.maxTemperature,
  );

  // Si el usuario está skipeando mucho lo reciente, bajar peso del corto plazo.
  const shortTermBlend = clamp(
    defaults.baseShortTermBlend - skipPressure * 0.25 + (1 - diversityPressure) * 0.05,
    defaults.minShortTermBlend,
    defaults.maxShortTermBlend,
  );

  return {
    epsilon: Number(epsilon.toFixed(4)),
    temperature: Number(temperature.toFixed(4)),
    shortTermBlend: Number(shortTermBlend.toFixed(4)),
    explorePressure: Number(explorePressure.toFixed(4)),
  };
}

/**
 * Softmax sampling without replacement → lista explorada.
 * Con probabilidad epsilon, fuerza un pick casi uniforme del resto.
 * @param {Array<{ recommendationScore?: number }>} scored
 * @param {number} limit
 * @param {{ epsilon?: number, temperature?: number, random?: () => number }} [options]
 */
export function sampleExploredRanking(
  scored,
  limit,
  { epsilon = EXPLORATION_DEFAULTS.baseEpsilon, temperature = EXPLORATION_DEFAULTS.baseTemperature, random = Math.random } = {},
) {
  const pool = (scored || []).filter((track) => track?.videoId);
  if (!pool.length) return [];

  const target = Math.max(1, Math.min(limit, pool.length));
  /** @type {typeof pool} */
  const picked = [];
  const remaining = pool.slice();

  while (picked.length < target && remaining.length) {
    const explore = random() < epsilon;
    let index = 0;

    if (explore || remaining.length === 1) {
      index = Math.floor(random() * remaining.length);
    } else {
      const weights = remaining.map((track) => {
        const score = Number(track.recommendationScore);
        const safe = Number.isFinite(score) ? score : 0;
        // temperature alta ⇒ distribución más plana
        return Math.exp(safe / Math.max(0.05, temperature));
      });
      const total = weights.reduce((sum, value) => sum + value, 0);
      if (!(total > 0)) {
        index = Math.floor(random() * remaining.length);
      } else {
        let cursor = random() * total;
        for (let i = 0; i < weights.length; i += 1) {
          cursor -= weights[i];
          if (cursor <= 0) {
            index = i;
            break;
          }
          index = i;
        }
      }
    }

    picked.push({
      ...remaining[index],
      explorationPick: explore ? "epsilon" : "softmax",
    });
    remaining.splice(index, 1);
  }

  return picked;
}

/**
 * Combina afinidades corto/largo plazo.
 * @param {Map<string, number>} shortMap
 * @param {Map<string, number>} longMap
 * @param {number} shortBlend
 */
export function blendAffinityMaps(shortMap, longMap, shortBlend) {
  const blend = clamp(shortBlend, 0, 1);
  const keys = new Set([
    ...((shortMap && shortMap.keys()) || []),
    ...((longMap && longMap.keys()) || []),
  ]);
  /** @type {Map<string, number>} */
  const out = new Map();
  for (const key of keys) {
    const shortValue = shortMap?.get(key) || 0;
    const longValue = longMap?.get(key) || 0;
    out.set(key, shortValue * blend + longValue * (1 - blend));
  }
  return out;
}
