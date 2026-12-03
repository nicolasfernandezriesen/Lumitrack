// Descarga de canciones al disco ("Tu biblioteca").
//
// Cada canción ocupa tres archivos en DOWNLOADS_DIR, todos con el videoId:
//   <id>.m4a    audio con metadatos y portada incrustados (título, artista…)
//   <id>.cover  portada original (la UI la sirve sin red)
//   <id>.json   metadatos para listar la biblioteca; se escribe al final, así
//               que su existencia marca una descarga completa.
// La carpeta vive fuera de la base SQLite: el desinstalador la borra siempre.
import { spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import {
  access,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { DOWNLOADS_DIR } from "../db/paths.js";
import {
  ffmpegDir,
  ffmpegPath,
  hasLocalFfmpeg,
  ytDlpPath,
} from "../infrastructure/binaries.js";
import * as audioCache from "../infrastructure/audioCache.js";
import { VIDEO_ID_RE, watchUrl } from "../infrastructure/youtubeAudio.js";

/** Descargas simultáneas máximas; el resto espera en cola. */
const MAX_PARALLEL = 2;
const COVER_TIMEOUT_MS = 15_000;
const COVER_MAX_BYTES = 8 * 1024 * 1024;
/** m4a primero: ya es AAC y se copia sin recodificar. */
const DOWNLOAD_FORMAT = "ba[ext=m4a]/ba";
const COVER_HOSTS = [
  "ytimg.com",
  "googleusercontent.com",
  "ggpht.com",
  "youtube.com",
];

/** @type {Map<string, Promise<{ status: string, item: object }>>} */
const inflight = new Map();
/** @type {Set<import("node:child_process").ChildProcess>} */
const activeProcesses = new Set();
/** @type {Array<() => void>} */
const waiting = [];
let running = 0;
let aborted = false;
/** Descargas ya quitadas de la biblioteca cuyo archivo espera a que termine de sonar. */
const pendingRemoval = new Set();

// ───────────────────────── rutas ─────────────────────────

export function downloadsDir() {
  return DOWNLOADS_DIR;
}

function audioFile(videoId) {
  return path.join(DOWNLOADS_DIR, `${videoId}.m4a`);
}

function metaFile(videoId) {
  return path.join(DOWNLOADS_DIR, `${videoId}.json`);
}

export function coverFile(videoId) {
  return path.join(DOWNLOADS_DIR, `${videoId}.cover`);
}

function workDir(videoId) {
  return path.join(DOWNLOADS_DIR, `.tmp-${videoId}`);
}

// ───────────────────────── entrada ─────────────────────────

function cleanText(value, max) {
  if (typeof value !== "string") return null;
  const text = value.replace(/[\r\n\0]+/g, " ").trim().slice(0, max);
  return text || null;
}

function isCoverUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    return COVER_HOSTS.some(
      (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
    );
  } catch {
    return false;
  }
}

/** Valida y normaliza lo que manda la UI. @throws error con `status` 400 */
export function normalizeDownloadInput(input) {
  const videoId = typeof input?.videoId === "string" ? input.videoId.trim() : "";
  if (!VIDEO_ID_RE.test(videoId)) {
    throw Object.assign(new Error("videoId inválido."), { status: 400 });
  }
  const duration =
    Number.isFinite(input.duration) && input.duration > 0
      ? Math.round(input.duration)
      : null;
  return {
    videoId,
    title: cleanText(input.title, 200) || "Sin título",
    artist: cleanText(input.artist, 200),
    artistId: cleanText(input.artistId, 80),
    album: cleanText(input.album, 200),
    genre: cleanText(input.genre, 80),
    duration,
    thumbnail: isCoverUrl(input.thumbnail) ? input.thumbnail : null,
  };
}

// ───────────────────────── biblioteca ─────────────────────────

function toItem(meta, hasCover) {
  const remote =
    meta.thumbnail || `https://i.ytimg.com/vi/${meta.videoId}/hqdefault.jpg`;
  const local = `/api/downloads/${meta.videoId}/cover?v=${meta.downloadedAt}`;
  return {
    type: "song",
    videoId: meta.videoId,
    title: meta.title,
    artist: meta.artist || "Desconocido",
    artistId: meta.artistId || null,
    genre: meta.genre || null,
    album: meta.album || null,
    duration: meta.duration ?? null,
    thumbnail: hasCover ? local : remote,
    thumbnailCandidates: hasCover ? [local, remote] : [remote],
    downloadedAt: meta.downloadedAt,
    source: "manual",
  };
}

async function readItem(videoId) {
  try {
    const meta = JSON.parse(await readFile(metaFile(videoId), "utf8"));
    if (meta?.videoId !== videoId || typeof meta.title !== "string") return null;
    await access(audioFile(videoId));
    const hasCover = await access(coverFile(videoId)).then(
      () => true,
      () => false,
    );
    return toItem(meta, hasCover);
  } catch {
    return null;
  }
}

/** Canciones descargadas, la más reciente primero. */
export async function listDownloads() {
  let names;
  try {
    names = await readdir(DOWNLOADS_DIR);
  } catch (err) {
    if (err?.code === "ENOENT") return [];
    throw err;
  }
  const ids = names
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length))
    .filter((id) => VIDEO_ID_RE.test(id) && !pendingRemoval.has(id));
  const items = (await Promise.all(ids.map(readItem))).filter(Boolean);
  return items.sort((a, b) => b.downloadedAt - a.downloadedAt);
}

/** Ruta del audio local si la canción está completamente descargada. */
export function localAudioPath(videoId) {
  if (!VIDEO_ID_RE.test(videoId)) return null;
  return existsSync(metaFile(videoId)) && existsSync(audioFile(videoId))
    ? audioFile(videoId)
    : null;
}

export function hasCover(videoId) {
  return VIDEO_ID_RE.test(videoId) && existsSync(coverFile(videoId));
}

/** Tipo MIME de una portada guardada, según sus primeros bytes. */
export function sniffImageType(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    return "image/jpeg";
  }
  if (buffer.length >= 4 && buffer.toString("latin1", 1, 4) === "PNG") {
    return "image/png";
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("latin1", 0, 4) === "RIFF" &&
    buffer.toString("latin1", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

// ───────────────────────── procesos ─────────────────────────

function run(command, args) {
  return new Promise((resolve, reject) => {
    if (aborted) {
      reject(new Error("La app se está cerrando."));
      return;
    }
    let proc;
    try {
      proc = spawn(command, args, {
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
      });
    } catch (err) {
      reject(err);
      return;
    }
    activeProcesses.add(proc);
    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-2_000);
    });
    proc.on("error", (err) => {
      activeProcesses.delete(proc);
      reject(err);
    });
    proc.on("close", (code) => {
      activeProcesses.delete(proc);
      resolve({ code, stderr });
    });
  });
}

/** Baja el mejor audio a `dir/audio.<ext>` y devuelve su ruta. */
async function fetchAudio(videoId, dir) {
  const args = [
    "-f",
    DOWNLOAD_FORMAT,
    "-o",
    path.join(dir, "audio.%(ext)s"),
    "--no-playlist",
    "--no-mtime",
    "--no-progress",
    "--quiet",
    "--no-warnings",
  ];
  if (hasLocalFfmpeg()) args.push("--ffmpeg-location", ffmpegDir());
  args.push(watchUrl(videoId));

  let result;
  try {
    result = await run(ytDlpPath(), args);
  } catch {
    throw new Error("yt-dlp no está disponible. Reiniciá la app e intentá de nuevo.");
  }
  const file = (await readdir(dir)).find(
    (name) => name.startsWith("audio.") && !/\.(part|ytdl|temp)$/i.test(name),
  );
  if (result.code !== 0 || !file) {
    console.error("[downloads] yt-dlp falló:", result.stderr.slice(-500));
    throw new Error("No se pudo descargar el audio de esta canción.");
  }
  return path.join(dir, file);
}

/** Descarga la portada; null si no hay o falla (la canción se guarda igual). */
async function fetchCover(meta, dir) {
  const urls = [
    meta.thumbnail,
    `https://i.ytimg.com/vi/${meta.videoId}/hqdefault.jpg`,
  ].filter(Boolean);
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(COVER_TIMEOUT_MS),
        redirect: "follow",
      });
      if (!res.ok) continue;
      const buffer = Buffer.from(await res.arrayBuffer());
      if (!buffer.length || buffer.length > COVER_MAX_BYTES) continue;
      if (!sniffImageType(buffer)) continue;
      const file = path.join(dir, "cover.img");
      await writeFile(file, buffer);
      return file;
    } catch {
      // Se prueba la siguiente miniatura.
    }
  }
  return null;
}

/** Argumentos de ffmpeg: audio → m4a con metadatos y portada incrustados. */
export function buildFfmpegArgs({ input, cover, output, reencode, meta }) {
  const args = ["-y", "-hide_banner", "-loglevel", "error", "-i", input];
  if (cover) args.push("-i", cover);
  args.push("-map", "0:a:0");
  if (cover) args.push("-map", "1:v:0");
  if (reencode) args.push("-c:a", "aac", "-b:a", "192k");
  else args.push("-c:a", "copy");
  if (cover) {
    args.push(
      "-c:v",
      "mjpeg",
      "-pix_fmt",
      "yuvj420p",
      "-disposition:v:0",
      "attached_pic",
    );
  }
  args.push("-map_metadata", "-1");
  const tags = {
    title: meta.title,
    artist: meta.artist,
    album_artist: meta.artist,
    album: meta.album,
    genre: meta.genre,
    comment: `https://music.youtube.com/watch?v=${meta.videoId}`,
  };
  for (const [key, value] of Object.entries(tags)) {
    if (value) args.push("-metadata", `${key}=${value}`);
  }
  args.push("-movflags", "+faststart", output);
  return args;
}

async function embedMetadata({ input, cover, output, meta }) {
  const reencode = !/\.(m4a|mp4|aac)$/i.test(input);
  const attempt = (coverFile) =>
    run(
      ffmpegPath(),
      buildFfmpegArgs({ input, cover: coverFile, output, reencode, meta }),
    );

  let result;
  try {
    result = await attempt(cover);
    // Una portada rara no debe impedir guardar la canción.
    if (result.code !== 0 && cover) {
      await rm(output, { force: true });
      result = await attempt(null);
      cover = null;
    }
  } catch {
    throw new Error("ffmpeg no está disponible. Reiniciá la app e intentá de nuevo.");
  }
  if (result.code !== 0) {
    console.error("[downloads] ffmpeg falló:", result.stderr.slice(-500));
    throw new Error("No se pudieron guardar los metadatos de la canción.");
  }
  return cover;
}

// ───────────────────────── descarga ─────────────────────────

async function acquireSlot() {
  if (running < MAX_PARALLEL) {
    running += 1;
    return;
  }
  await new Promise((resolve) => waiting.push(resolve));
}

function releaseSlot() {
  const next = waiting.shift();
  if (next) next();
  else running -= 1;
}

async function performDownload(meta) {
  const { videoId } = meta;
  const dir = workDir(videoId);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  try {
    const audioIn = await fetchAudio(videoId, dir);
    const coverIn = await fetchCover(meta, dir);
    const output = path.join(dir, "out.m4a");
    const embedded = await embedMetadata({
      input: audioIn,
      cover: coverIn,
      output,
      meta,
    });

    if (aborted) throw new Error("La app se está cerrando.");

    const bytes = (await stat(output)).size;
    await rename(output, audioFile(videoId));
    if (coverIn) {
      await rename(coverIn, coverFile(videoId));
    } else {
      await rm(coverFile(videoId), { force: true });
    }
    const record = {
      ...meta,
      file: path.basename(audioFile(videoId)),
      bytes,
      coverEmbedded: !!embedded,
      downloadedAt: Date.now(),
    };
    // El .json va al final y de forma atómica: marca la descarga como completa.
    const tmpMeta = path.join(dir, "meta.json");
    await writeFile(tmpMeta, JSON.stringify(record, null, 2));
    await rename(tmpMeta, metaFile(videoId));
    return await readItem(videoId);
  } catch (err) {
    // Sin .json la canción no figura en la biblioteca: limpia lo que quedó.
    await rm(metaFile(videoId), { force: true });
    await rm(audioFile(videoId), { force: true });
    await rm(coverFile(videoId), { force: true });
    throw err;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Descarga una canción (audio + metadatos + portada). Pedidos repetidos del
 * mismo videoId comparten la misma descarga.
 * @returns {Promise<{ status: "downloaded" | "exists", item: object }>}
 */
export async function downloadSong(input) {
  const meta = normalizeDownloadInput(input);
  const { videoId } = meta;

  // Pedirla de nuevo cancela una baja pendiente (la canción sigue sonando).
  pendingRemoval.delete(videoId);

  const existing = inflight.get(videoId);
  if (existing) return existing;

  const job = (async () => {
    const already = localAudioPath(videoId) ? await readItem(videoId) : null;
    if (already) return { status: "exists", item: already };

    await mkdir(DOWNLOADS_DIR, { recursive: true });
    await acquireSlot();
    try {
      const item = await performDownload(meta);
      if (!item) throw new Error("No se pudo guardar la canción.");
      return { status: "downloaded", item };
    } finally {
      releaseSlot();
    }
  })();

  inflight.set(videoId, job);
  const clear = () => {
    if (inflight.get(videoId) === job) inflight.delete(videoId);
  };
  job.then(clear, clear);
  return job;
}

async function deleteFiles(videoId) {
  // El .json primero: sin él la canción deja de figurar como descargada.
  await rm(metaFile(videoId), { force: true });
  await rm(audioFile(videoId), { force: true });
  await rm(coverFile(videoId), { force: true });
}

/**
 * Quita una canción de la biblioteca (borra audio, portada y metadatos).
 *
 * Si es la que está sonando, la quita de la biblioteca al instante pero deja el
 * archivo hasta que termine de sonar (ver `finishPlayback`); mientras tanto
 * sigue en la caché RAM de la app, así que no se corta ni se pierde del historial
 * de reproducidas.
 * @returns {Promise<{ removed: boolean, deferred: boolean }>} `removed` es false
 *   si no estaba descargada
 * @throws si la canción todavía se está descargando (409)
 */
export async function removeDownload(videoId) {
  if (!VIDEO_ID_RE.test(videoId)) {
    throw Object.assign(new Error("videoId inválido."), { status: 400 });
  }
  if (inflight.has(videoId)) {
    throw Object.assign(new Error("La canción todavía se está descargando."), {
      status: 409,
    });
  }
  const existed = existsSync(metaFile(videoId)) || existsSync(audioFile(videoId));
  if (!existed) return { removed: false, deferred: false };

  if (audioCache.getCurrentId() === videoId) {
    pendingRemoval.add(videoId);
    return { removed: true, deferred: true };
  }
  pendingRemoval.delete(videoId);
  await deleteFiles(videoId);
  return { removed: true, deferred: false };
}

/**
 * Avisa que la reproducción de una canción terminó (empezó a sonar otra). Si
 * su descarga estaba pendiente de quitar, borra ahora los archivos.
 */
export async function finishPlayback(videoId) {
  if (!videoId || !pendingRemoval.has(videoId)) return;
  try {
    await deleteFiles(videoId);
    pendingRemoval.delete(videoId);
  } catch (err) {
    // Archivo en uso: queda pendiente y se reintenta en el próximo cambio.
    console.warn("[downloads] no se pudo quitar la descarga:", err.message);
  }
}

/** Borra ya las descargas pendientes (cierre de la app). */
export function flushPendingRemovals() {
  for (const videoId of [...pendingRemoval]) {
    try {
      for (const file of [metaFile(videoId), audioFile(videoId), coverFile(videoId)]) {
        rmSync(file, { force: true });
      }
      pendingRemoval.delete(videoId);
    } catch {
      // Se reintenta en el próximo cierre: no debe trabar la salida.
    }
  }
}

process.once("exit", flushPendingRemovals);

/** Corta las descargas en curso (cierre de la app). */
export function abortAllDownloads() {
  aborted = true;
  for (const proc of activeProcesses) {
    if (!proc.killed) proc.kill("SIGKILL");
  }
  activeProcesses.clear();
  flushPendingRemovals();
}
