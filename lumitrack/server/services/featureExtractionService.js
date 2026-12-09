// Fase C: análisis diferido de audio → track_features (cache en disco borrable).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { ffmpegPath, hasLocalFfmpeg, ytDlpPath, ffmpegDir } from "../infrastructure/binaries.js";
import * as audioCache from "../infrastructure/audioCache.js";
import { AUDIO_FORMAT, watchUrl } from "../infrastructure/youtubeAudio.js";
import { ANALYSIS_CACHE_DIR } from "../db/paths.js";
import * as tracksRepo from "../db/repositories/tracksRepository.js";
import * as trackFeaturesRepo from "../db/repositories/trackFeaturesRepository.js";

const VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const SAMPLE_RATE = 22050;
const MAX_PCM_SECONDS = 60;
const QUEUE_RETRY_MS = 2500;

/** @type {Set<string>} */
const queued = new Set();
/** @type {string[]} */
const queue = [];
let busy = false;
/** Cambia en cada reinicio del algoritmo: invalida los análisis en curso. */
let generation = 0;

async function ensureAnalysisDir() {
  await mkdir(ANALYSIS_CACHE_DIR, { recursive: true });
}

function extensionForContentType(contentType = "") {
  const value = String(contentType).toLowerCase();
  if (value.includes("webm")) return ".webm";
  if (value.includes("mp4") || value.includes("m4a") || value.includes("aac")) {
    return ".m4a";
  }
  if (value.includes("mpeg") || value.includes("mp3")) return ".mp3";
  if (value.includes("ogg") || value.includes("opus")) return ".ogg";
  return ".audio";
}

async function safeUnlink(filePath) {
  if (!filePath) return;
  try {
    await unlink(filePath);
  } catch {
    // Cache borrable: fallos de limpieza no son críticos.
  }
}

function runProcess(command, args, { timeoutMs = 120_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    /** @type {Buffer[]} */
    const stdoutChunks = [];
    /** @type {Buffer[]} */
    const stderrChunks = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      reject(new Error(`Timeout ejecutando ${path.basename(String(command))}`));
    }, timeoutMs);

    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(stdoutChunks),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

function parseLufs(stderr) {
  const match = stderr.match(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/i);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * Estima BPM + bandas espectrales desde PCM mono f32le.
 * @param {Float32Array} samples
 * @param {number} sampleRate
 */
export function analyzePcmFeatures(samples, sampleRate = SAMPLE_RATE) {
  if (!samples?.length) {
    return {
      bpm: null,
      energy: null,
      bass: null,
      mids: null,
      treble: null,
    };
  }

  const hop = 512;
  const win = 1024;
  const invWin = 1 / win;
  const totalSamples = samples.length;
  const frameCount = totalSamples > win ? Math.ceil((totalSamples - win) / hop) : 0;
  const envelope = new Float32Array(frameCount);
  let prevEnergy = 0;
  let totalEnergy = 0;
  let bassAcc = 0;
  let midsAcc = 0;
  let trebleAcc = 0;
  let bandCount = 0;

  for (let i = 0; i + win < totalSamples; i += hop) {
    let energy = 0;
    let bass = 0;
    let mids = 0;
    let treble = 0;
    const end = i + win - 1;

    // Diferencias locales aproximan contenido de alta frecuencia.
    for (let j = i; j < end; j += 1) {
      const sample = samples[j];
      const diff = sample - samples[j + 1];
      const abs = sample < 0 ? -sample : sample;
      energy += sample * sample;

      // Partición heurística por tasa de cambio (proxy de bandas).
      const activity = diff < 0 ? -diff : diff;
      if (activity < 0.02) bass += abs;
      else if (activity < 0.08) mids += abs;
      else treble += abs;
    }
    const last = samples[end];
    const lastAbs = last < 0 ? -last : last;
    energy += last * last;
    bass += lastAbs;

    energy = Math.sqrt(energy * invWin);
    totalEnergy += energy;
    bassAcc += bass * invWin;
    midsAcc += mids * invWin;
    trebleAcc += treble * invWin;

    const flux = energy > prevEnergy ? energy - prevEnergy : 0;
    envelope[bandCount++] = flux;
    prevEnergy = energy;
  }

  const meanEnergy = bandCount ? totalEnergy / bandCount : 0;
  const meanBass = bandCount ? bassAcc / bandCount : 0;
  const meanMids = bandCount ? midsAcc / bandCount : 0;
  const meanTreble = bandCount ? trebleAcc / bandCount : 0;
  const bandSum = meanBass + meanMids + meanTreble || 1;

  const bpm = estimateBpmFromEnvelope(envelope, sampleRate, hop);

  return {
    bpm,
    energy: clamp01(meanEnergy * 4),
    bass: clamp01(meanBass / bandSum),
    mids: clamp01(meanMids / bandSum),
    treble: clamp01(meanTreble / bandSum),
  };
}

function estimateBpmFromEnvelope(envelope, sampleRate, hop) {
  if (envelope.length < 32) return null;

  const frameRate = sampleRate / hop;
  const minLag = Math.round((60 / 180) * frameRate); // 180 BPM
  const maxLag = Math.round((60 / 70) * frameRate); // 70 BPM
  if (maxLag <= minLag || maxLag >= envelope.length) return null;

  let bestLag = minLag;
  let bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let corr = 0;
    let count = 0;
    for (let i = 0; i + lag < envelope.length; i += 1) {
      corr += envelope[i] * envelope[i + lag];
      count += 1;
    }
    const score = count ? corr / count : 0;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  if (!(bestScore > 0)) return null;
  const bpm = (60 * frameRate) / bestLag;
  if (!Number.isFinite(bpm) || bpm < 60 || bpm > 200) return null;
  return Math.round(bpm * 10) / 10;
}

async function materializeSample(videoId) {
  await ensureAnalysisDir();
  const cached = audioCache.get(videoId);
  if (cached?.buffer?.length) {
    const ext = extensionForContentType(cached.contentType);
    const samplePath = path.join(ANALYSIS_CACHE_DIR, `${videoId}${ext}`);
    await writeFile(samplePath, cached.buffer);
    return samplePath;
  }

  // Fallback: yt-dlp descarga un recorte corto a disco (cache borrable).
  const samplePath = path.join(ANALYSIS_CACHE_DIR, `${videoId}.m4a`);
  const args = [
    "-f",
    AUDIO_FORMAT,
    "--no-playlist",
    "--no-warnings",
    "-o",
    samplePath,
    "--download-sections",
    "*0:00-1:00",
    "--force-overwrites",
  ];
  if (hasLocalFfmpeg()) args.push("--ffmpeg-location", ffmpegDir());
  args.push(watchUrl(videoId));

  const result = await runProcess(ytDlpPath(), args, { timeoutMs: 180_000 });
  if (result.code !== 0 || !existsSync(samplePath)) {
    throw new Error(
      `Sin audio en caché RAM y yt-dlp no pudo crear sample: ${result.stderr.slice(-300)}`,
    );
  }
  return samplePath;
}

async function extractWithFfmpeg(samplePath) {
  // Una sola pasada de ffmpeg: ebur128 es transparente sobre el audio y emite LUFS por stderr
  // mientras stdout entrega el PCM f32le decodificado.
  const combinedArgs = [
    "-hide_banner",
    "-nostats",
    "-i",
    samplePath,
    "-t",
    String(MAX_PCM_SECONDS),
    "-af",
    "ebur128=peak=true",
    "-ac",
    "1",
    "-ar",
    String(SAMPLE_RATE),
    "-f",
    "f32le",
    "pipe:1",
  ];
  let pcmResult = await runProcess(ffmpegPath(), combinedArgs, {
    timeoutMs: 120_000,
  });
  let lufsI = null;
  if (pcmResult.code === 0 && pcmResult.stdout.length) {
    lufsI = parseLufs(pcmResult.stderr);
  } else {
    // Fallback sin ebur128 por si un build de ffmpeg no trae el filtro.
    const pcmOnlyArgs = [
      "-hide_banner",
      "-nostats",
      "-i",
      samplePath,
      "-t",
      String(MAX_PCM_SECONDS),
      "-ac",
      "1",
      "-ar",
      String(SAMPLE_RATE),
      "-f",
      "f32le",
      "pipe:1",
    ];
    pcmResult = await runProcess(ffmpegPath(), pcmOnlyArgs, {
      timeoutMs: 120_000,
    });
    if (pcmResult.code !== 0 || !pcmResult.stdout.length) {
      throw new Error(`ffmpeg PCM falló: ${pcmResult.stderr.slice(-300)}`);
    }
  }

  // Vista directa sin copiar cuando el buffer ya está alineado a 4 bytes.
  const raw = pcmResult.stdout;
  const aligned = raw.byteOffset % 4 === 0 ? raw : Buffer.from(raw);
  const sampleCount = Math.floor(aligned.byteLength / 4);
  const samples = new Float32Array(
    aligned.buffer,
    aligned.byteOffset,
    sampleCount,
  );
  const pcmFeatures = analyzePcmFeatures(samples, SAMPLE_RATE);

  // Energy: mezcla RMS + loudness invertida normalizada.
  let energy = pcmFeatures.energy;
  if (Number.isFinite(lufsI)) {
    // LUFS típico -5..-30 → 1..0
    const fromLufs = clamp01((-lufsI - 5) / 25);
    energy = clamp01(energy * 0.5 + fromLufs * 0.5);
  }

  return {
    ...pcmFeatures,
    energy,
    lufsI,
  };
}

async function analyzeVideoId(videoId) {
  if (!VIDEO_ID_RE.test(videoId)) {
    throw new Error("videoId inválido");
  }
  if (!hasLocalFfmpeg() && ffmpegPath() === "ffmpeg") {
    // Todavía puede existir en PATH; se intenta igual.
  }

  const existing = trackFeaturesRepo.getByVideoId(videoId);
  if (existing?.status === "ready") return existing;

  // Asegura fila en tracks por FK.
  if (!tracksRepo.getByVideoId(videoId)) {
    tracksRepo.upsert({
      videoId,
      title: videoId,
    });
  }

  trackFeaturesRepo.markPending(videoId);

  const startedGeneration = generation;
  let samplePath = null;
  try {
    samplePath = await materializeSample(videoId);
    const features = await extractWithFfmpeg(samplePath);
    // Si el algoritmo se reinició durante el análisis, el resultado se descarta.
    if (startedGeneration !== generation) return null;
    trackFeaturesRepo.markReady({
      videoId,
      bpm: features.bpm,
      energy: features.energy,
      bass: features.bass,
      mids: features.mids,
      treble: features.treble,
      lufsI: features.lufsI,
    });
    return trackFeaturesRepo.getByVideoId(videoId);
  } catch (err) {
    if (startedGeneration === generation) {
      trackFeaturesRepo.markError(videoId, err.message || String(err));
    }
    throw err;
  } finally {
    await safeUnlink(samplePath);
  }
}

async function pumpQueue() {
  if (busy) return;
  const videoId = queue.shift();
  if (!videoId) return;

  busy = true;
  try {
    await analyzeVideoId(videoId);
  } catch (err) {
    console.warn(
      `Análisis de features falló (${videoId}):`,
      err.message || err,
    );
  } finally {
    queued.delete(videoId);
    busy = false;
    if (queue.length) {
      setTimeout(() => {
        void pumpQueue();
      }, 50);
    }
  }
}

/**
 * Encola análisis diferido. No bloquea reproducción.
 * @param {string} videoId
 */
export function enqueueFeatureAnalysis(videoId) {
  if (!VIDEO_ID_RE.test(videoId)) return false;
  const existing = trackFeaturesRepo.getByVideoId(videoId);
  if (existing?.status === "ready") return false;
  if (existing?.status === "pending" && queued.has(videoId)) return false;
  if (queued.has(videoId)) return false;

  queued.add(videoId);
  queue.push(videoId);
  setTimeout(() => {
    void pumpQueue();
  }, QUEUE_RETRY_MS);
  return true;
}

/** Útil para tests / diagnóstico. */
export async function analyzeTrackNow(videoId) {
  return analyzeVideoId(videoId);
}

/** Vacía la cola y descarta el análisis en curso (reinicio del algoritmo). */
export function resetFeatureAnalysis() {
  generation += 1;
  queue.length = 0;
  queued.clear();
}

export function getFeatureAnalysisQueueSize() {
  return queue.length + (busy ? 1 : 0);
}
