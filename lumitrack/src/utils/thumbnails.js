export const FALLBACK_THUMBNAIL =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 42 42'%3E%3Crect width='42' height='42' rx='6' fill='%2326262c'/%3E%3Cpath d='M25 9v17.5a5 5 0 1 1-2-4V14l11-2v11.5a5 5 0 1 1-2-4V9z' fill='%238b7cff'/%3E%3C/svg%3E";

/**
 * Handler de `@error` para <img>: prueba las miniaturas alternativas del item
 * (`thumbnailCandidates`) y, si ninguna carga, muestra un ícono genérico.
 */
export function handleThumbnailError(event, item) {
  const image = event.currentTarget;
  if (image.dataset.thumbnailFallback) return;
  const candidates = item?.thumbnailCandidates || [];
  const nextIndex = Number(image.dataset.thumbnailIndex || 0) + 1;
  if (nextIndex < candidates.length) {
    image.dataset.thumbnailIndex = String(nextIndex);
    image.src = candidates[nextIndex];
    return;
  }
  image.classList.add("result-thumbnail-unavailable");
  image.dataset.thumbnailFallback = "true";
  image.src = FALLBACK_THUMBNAIL;
}
