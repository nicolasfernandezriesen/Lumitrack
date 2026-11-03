/** Límites de rendimiento leídos en el momento de uso (defaults + DB + memoria). */
import { getSettings, onSettingsChanged } from "./settingsService.js";

export function getLimits() {
  const s = getSettings();
  return {
    audioCacheHistory: s.audioCacheHistory,
    audioCachePrefetch: s.audioCachePrefetch,
    earlyPrefetch: s.earlyPrefetch,
    urlWindowHistory: s.urlWindowHistory,
    urlWindowUpcoming: s.urlWindowUpcoming,
    urlConcurrency: s.urlConcurrency,
    sectionCacheMb: s.sectionCacheMb,
    sectionCacheEntries: s.sectionCacheEntries,
  };
}

/**
 * Reaplica límites cuando cambian los settings (perfil o ajuste suelto).
 * @param {(limits: ReturnType<typeof getLimits>) => void} callback
 * @returns {() => void}
 */
export function onLimitsChanged(callback) {
  return onSettingsChanged(() => {
    callback(getLimits());
  });
}
