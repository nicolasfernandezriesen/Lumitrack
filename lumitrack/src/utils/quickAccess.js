/** Etiqueta visible de cada origen de item en el acceso rápido. */
export const BADGE_LABELS = Object.freeze({
  top: "Tu top",
  recommended: "Recomendado",
  trending: "Tendencia",
});

/** Segundos → "m:ss" o "h:mm:ss". Vacío si no hay duración válida. */
export function formatDuration(duration) {
  if (!Number.isFinite(duration) || duration < 0) return "";
  const totalMinutes = Math.floor(duration / 60);
  const seconds = Math.floor(duration % 60)
    .toString()
    .padStart(2, "0");
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}
