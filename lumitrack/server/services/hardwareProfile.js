/** Recomendación de perfil de rendimiento a partir de datos de hardware (solo Node). */

const GIB = 1024 ** 3;

/** Umbrales en un solo lugar. */
export const HARDWARE_THRESHOLDS = {
  lowRamBytes: 6 * GIB,
  midRamBytes: 12 * GIB,
  lowThreads: 2,
  midThreads: 4,
};

/**
 * @param {{ totalMemBytes?: number|null, threads?: number|null, gpuAccelerated?: boolean|null }} input
 * @returns {"alto"|"medio"|"bajo"}
 */
export function recommendProfile({ totalMemBytes, threads, gpuAccelerated } = {}) {
  const { lowRamBytes, midRamBytes, lowThreads, midThreads } = HARDWARE_THRESHOLDS;

  // undefined/null se ignoran (no bajan el perfil).
  if (
    (totalMemBytes != null && totalMemBytes < lowRamBytes) ||
    (threads != null && threads <= lowThreads) ||
    gpuAccelerated === false
  ) {
    return "bajo";
  }

  if (
    (totalMemBytes != null && totalMemBytes < midRamBytes) ||
    (threads != null && threads <= midThreads)
  ) {
    return "medio";
  }

  return "alto";
}
