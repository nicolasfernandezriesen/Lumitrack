// Descarga de audio desde el CDN que reanuda con Range si la conexión se corta.

const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/** Tiempo máximo esperando al CDN antes de dar la conexión por colgada. */
const STALL_MS = 15_000;
/** Intentos seguidos sin recibir un solo byte antes de rendirse. */
const MAX_FAILED_ATTEMPTS = 3;
const RETRY_DELAY_MS = 500;

/** Corta el intento si la promesa (conexión o lectura) no responde a tiempo. */
async function guard(promise, attempt) {
  const timer = setTimeout(() => attempt.abort(new Error("El CDN dejó de enviar datos")), STALL_MS);
  try {
    return await promise;
  } finally {
    clearTimeout(timer);
  }
}

async function request(url, offset, signal) {
  const attempt = new AbortController();
  const headers = {
    "User-Agent": USER_AGENT,
    Referer: "https://www.youtube.com/",
    Origin: "https://www.youtube.com",
  };
  if (offset > 0) headers.Range = `bytes=${offset}-`;
  const response = await guard(
    fetch(url, { headers, signal: AbortSignal.any([signal, attempt.signal]), redirect: "follow" }),
    attempt,
  );
  return { response, attempt };
}

function discard({ response, attempt }) {
  response.body?.cancel?.().catch(() => {});
  attempt.abort();
}

/**
 * Abre el audio completo. Devuelve null si el CDN no lo entrega.
 * `chunks` solo termina sin error cuando llegaron todos los bytes anunciados.
 * @param {string} url
 * @param {{ signal: AbortSignal, refreshUrl?: () => Promise<string | null | undefined> }} options
 */
export async function openCdnAudio(url, { signal, refreshUrl }) {
  const first = await request(url, 0, signal);
  if (first.response.status !== 200 || !first.response.body) {
    discard(first);
    return null;
  }

  const length = Number.parseInt(first.response.headers.get("content-length"), 10);
  const expectedLength = Number.isFinite(length) && length > 0 ? length : null;

  async function resume(offset) {
    const next = await request(url, offset, signal);
    const { status, headers, body } = next.response;
    const match = /bytes (\d+)-\d+\/(\d+|\*)/.exec(headers.get("content-range") || "");
    const sameFile =
      match &&
      Number(match[1]) === offset &&
      (!expectedLength || Number(match[2]) === expectedLength);
    if (status === 206 && body && sameFile) return next;

    discard(next);
    // URL vencida o rechazada: se pide una nueva para el próximo intento.
    if ((status === 403 || status === 410) && refreshUrl) {
      url = (await refreshUrl()) || url;
    }
    throw new Error(`El CDN no permitió reanudar (HTTP ${status})`);
  }

  async function* chunks() {
    let current = first;
    let received = 0;
    let failedAttempts = 0;

    while (true) {
      const before = received;
      let failure = null;
      try {
        current ??= await resume(received);
        const reader = current.response.body.getReader();
        while (true) {
          const { done, value } = await guard(reader.read(), current.attempt);
          if (done) break;
          received += value.length;
          yield value;
        }
      } catch (err) {
        failure = err;
      } finally {
        current?.attempt.abort();
        current = null;
      }

      signal.throwIfAborted();
      if (expectedLength ? received >= expectedLength : !failure) return;

      failedAttempts = received > before ? 0 : failedAttempts + 1;
      const reason = failure?.message || "respuesta incompleta";
      if (failedAttempts >= MAX_FAILED_ATTEMPTS) {
        throw new Error(`Descarga incompleta (${received}/${expectedLength ?? "?"} bytes): ${reason}`);
      }
      console.warn(`[cdn] descarga cortada en el byte ${received}, reanudando: ${reason}`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * failedAttempts));
      signal.throwIfAborted();
    }
  }

  return {
    contentType: first.response.headers.get("content-type"),
    expectedLength,
    chunks: chunks(),
  };
}
