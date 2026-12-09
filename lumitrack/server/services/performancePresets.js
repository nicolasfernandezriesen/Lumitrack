/** Presets de rendimiento: fuente única de verdad (el front los pide por API). */

export const PRESETS = {
  alto: {
    fpsCap: 30,
    barCount: 100,
    fftSize: 4096,
    analyserSmoothing: 0.75,
    visualFx: "full",
    barGlow: "full",
    backdropBlur: true,
    queueHistory: 15,
    queueUpcoming: 30,
    audioCacheHistory: 4,
    audioCachePrefetch: 2,
    earlyPrefetch: true,
    urlWindowHistory: 4,
    urlWindowUpcoming: 20,
    urlConcurrency: 3,
    sectionCacheMb: 128,
    sectionCacheEntries: 5,
  },
  medio: {
    fpsCap: 20,
    barCount: 80,
    fftSize: 2048,
    analyserSmoothing: 0.65,
    visualFx: "reduced",
    barGlow: "full",
    backdropBlur: false,
    queueHistory: 10,
    queueUpcoming: 20,
    audioCacheHistory: 2,
    audioCachePrefetch: 1,
    earlyPrefetch: true,
    urlWindowHistory: 2,
    urlWindowUpcoming: 20,
    urlConcurrency: 2,
    sectionCacheMb: 64,
    sectionCacheEntries: 3,
  },
  bajo: {
    fpsCap: 15,
    barCount: 60,
    fftSize: 1024,
    analyserSmoothing: 0.5,
    visualFx: "minimal",
    barGlow: "low",
    backdropBlur: false,
    queueHistory: 4,
    queueUpcoming: 10,
    audioCacheHistory: 1,
    audioCachePrefetch: 1,
    earlyPrefetch: false,
    urlWindowHistory: 1,
    urlWindowUpcoming: 6,
    urlConcurrency: 1,
    sectionCacheMb: 16,
    sectionCacheEntries: 1,
  },
};

/** Claves de ajuste que forman un preset (sin perfProfile / perfProfileSource). */
export const PRESET_KEYS = Object.keys(PRESETS.alto);

export function isPresetName(name) {
  return Object.hasOwn(PRESETS, name);
}
