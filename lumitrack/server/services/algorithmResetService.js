// Reinicio del algoritmo: deja la app como en el primer uso (sin historial,
// features ni recomendaciones personalizadas). No toca settings, la ventana
// ni las cachés de reproducción (audio/URLs en memoria).
import * as algorithmRepo from "../db/repositories/algorithmRepository.js";
import { resetFeatureAnalysis } from "./featureExtractionService.js";
import { invalidatePendingEnrichment } from "./playMemoryService.js";
import { clearQuickAccessCache } from "./quickAccessService.js";

/**
 * @returns {Record<string, number>} filas eliminadas por tabla
 * @throws si el borrado falla (la transacción se revierte y nada cambia)
 */
export function resetAlgorithm() {
  // Primero se cortan los procesos que podrían reescribir datos viejos
  // (cola de análisis, enriquecimiento de metadata)...
  resetFeatureAnalysis();
  invalidatePendingEnrichment();

  // ...luego se borra y, recién entonces, se descartan las cachés derivadas.
  const deleted = algorithmRepo.deleteAll();
  clearQuickAccessCache();
  return deleted;
}
