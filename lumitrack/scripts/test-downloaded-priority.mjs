/**
 * Verifica que una canción descargada tenga prioridad sobre el fetch remoto:
 * se sirve desde disco (con Range), figura como cacheada y no se resuelve su
 * URL con yt-dlp. Un spawn falso registra cada invocación de yt-dlp; si el
 * servidor lo llamara para una canción descargada, la prueba falla. Sin red.
 * Uso: node scripts/test-downloaded-priority.mjs
 */
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import express from "express";

const root = mkdtempSync(path.join(tmpdir(), "lumitrack-priority-"));
const downloadsDir = path.join(root, "downloads");
mkdirSync(downloadsDir, { recursive: true });

process.env.LUMITRACK_DATA_DIR = path.join(root, "data");
process.env.LUMITRACK_DOWNLOADS_DIR = downloadsDir;

// yt-dlp falso: cada spawn se anota y termina con error, sin tocar la red.
const spawned = [];
childProcess.spawn = (_command, args = []) => {
  spawned.push(args.join(" "));
  const proc = new EventEmitter();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.killed = false;
  proc.kill = () => {
    proc.killed = true;
  };
  setImmediate(() => {
    proc.stdout.end();
    proc.stderr.end();
    proc.emit("close", 1);
  });
  return proc;
};
syncBuiltinESMExports();

const { default: streamRoutes } = await import("../server/routes/streamRoutes.js");
const downloads = await import("../server/services/downloadService.js");
const directUrl = await import("../server/services/directUrlService.js");
const streamService = await import("../server/services/streamService.js");
const audioCache = await import("../server/infrastructure/audioCache.js");

const DOWNLOADED = "aaaaaaaaaaa";
const REMOTE = "bbbbbbbbbbb";
const AUDIO = Buffer.from("0123456789".repeat(100));

writeFileSync(path.join(downloadsDir, `${DOWNLOADED}.m4a`), AUDIO);
writeFileSync(
  path.join(downloadsDir, `${DOWNLOADED}.json`),
  JSON.stringify({ videoId: DOWNLOADED, title: "Descargada", downloadedAt: 1 }),
);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const called = (id) => spawned.some((line) => line.includes(id));

let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL ${name}\n     ${err.message}`);
  }
}

const app = express();
app.use("/api", streamRoutes);
const server = await new Promise((resolve) => {
  const s = app.listen(0, "127.0.0.1", () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}/api`;

await check("la descargada figura como disponible sin red", async () => {
  assert.equal(streamService.isCached(DOWNLOADED), true);
  assert.equal(streamService.isCached(REMOTE), false);
  assert.equal(await streamService.waitUntilCached(DOWNLOADED), true);
  assert.deepEqual(await (await fetch(`${base}/cached/${DOWNLOADED}`)).json(), {
    cached: true,
  });
});

await check("el stream sale del archivo local, completo y con Range", async () => {
  const full = await fetch(`${base}/stream/${DOWNLOADED}`);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("content-type"), "audio/mp4");
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), AUDIO);

  audioCache.clear();
  const part = await fetch(`${base}/stream/${DOWNLOADED}`, {
    headers: { Range: "bytes=10-19" },
  });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 10-19/${AUDIO.length}`);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), AUDIO.subarray(10, 20));
  assert.equal(spawned.length, 0, "no debe lanzar yt-dlp");
});

await check("no se resuelve la URL remota de una descargada", async () => {
  directUrl.prefetch([DOWNLOADED, REMOTE]);
  directUrl.setPlaylistWindow({ current: DOWNLOADED, upcoming: [DOWNLOADED, REMOTE] });
  await wait(500);
  assert.equal(called(DOWNLOADED), false, "yt-dlp se invocó para la descargada");
  assert.equal(called(REMOTE), true, "la no descargada sí debe resolverse");
});

await check("el prefetch de la siguiente usa el archivo local", async () => {
  audioCache.clear();
  spawned.length = 0;
  streamService.setPlaylistWindow({ current: REMOTE, history: [], upcoming: [DOWNLOADED] });
  await wait(500);
  assert.equal(audioCache.has(DOWNLOADED), true, "debe quedar precargada en RAM");
  assert.equal(called(DOWNLOADED), false);
  streamService.abortAllStreams();
});

await check("quitar la que está sonando espera a que termine de sonar", async () => {
  audioCache.clear();
  spawned.length = 0;
  const audioPath = path.join(downloadsDir, `${DOWNLOADED}.m4a`);

  // Suena la descargada (queda en la caché RAM como actual).
  const play = await fetch(`${base}/stream/${DOWNLOADED}`);
  await play.arrayBuffer();
  assert.equal(audioCache.getCurrentId(), DOWNLOADED);

  const removal = await downloads.removeDownload(DOWNLOADED);
  assert.deepEqual(removal, { removed: true, deferred: true });
  // Ya no figura en la biblioteca, pero el archivo sigue y la canción no se corta.
  assert.deepEqual(await downloads.listDownloads(), []);
  assert.equal(existsSync(audioPath), true);
  const again = await fetch(`${base}/stream/${DOWNLOADED}`, {
    headers: { Range: "bytes=0-9" },
  });
  assert.equal(again.status, 206);
  await again.arrayBuffer();

  // Al empezar otra canción, la anterior terminó: se borra el archivo...
  const next = await fetch(`${base}/stream/${REMOTE}`);
  await next.arrayBuffer();
  await wait(300);
  assert.equal(existsSync(audioPath), false, "debía borrarse al terminar de sonar");
  assert.equal(downloads.localAudioPath(DOWNLOADED), null);
  // ...pero sigue en la caché de ya sonadas: volver atrás no pide nada a la red.
  assert.equal(audioCache.has(DOWNLOADED), true);
  spawned.length = 0;
  const back = await fetch(`${base}/stream/${DOWNLOADED}`);
  assert.equal(back.status, 200);
  assert.deepEqual(Buffer.from(await back.arrayBuffer()), AUDIO);
  assert.equal(called(DOWNLOADED), false);
});

await check("volver a descargar cancela la baja pendiente", async () => {
  audioCache.clear();
  const id = "ccccccccccc";
  writeFileSync(path.join(downloadsDir, `${id}.m4a`), AUDIO);
  writeFileSync(
    path.join(downloadsDir, `${id}.json`),
    JSON.stringify({ videoId: id, title: "C", downloadedAt: 2 }),
  );
  await (await fetch(`${base}/stream/${id}`)).arrayBuffer();
  assert.deepEqual(await downloads.removeDownload(id), { removed: true, deferred: true });
  const redo = await downloads.downloadSong({ videoId: id, title: "C" });
  assert.equal(redo.status, "exists");
  assert.equal((await downloads.listDownloads()).length, 1);
  // Al cambiar de canción ya no se borra.
  await (await fetch(`${base}/stream/${REMOTE}`)).arrayBuffer();
  await wait(300);
  assert.ok(downloads.localAudioPath(id));
  await downloads.removeDownload(id);
  downloads.flushPendingRemovals();
  assert.equal(downloads.localAudioPath(id), null, "al cerrar la app se borra lo pendiente");
});

await check("tras quitar la descarga vuelve al camino remoto", async () => {
  audioCache.clear();
  spawned.length = 0;
  writeFileSync(path.join(downloadsDir, `${DOWNLOADED}.m4a`), AUDIO);
  writeFileSync(
    path.join(downloadsDir, `${DOWNLOADED}.json`),
    JSON.stringify({ videoId: DOWNLOADED, title: "Descargada", downloadedAt: 1 }),
  );
  assert.deepEqual(await downloads.removeDownload(DOWNLOADED), {
    removed: true,
    deferred: false,
  });
  assert.equal(streamService.isCached(DOWNLOADED), false);
  const res = await fetch(`${base}/stream/${DOWNLOADED}`);
  await res.arrayBuffer();
  assert.notEqual(res.status, 200);
  assert.equal(called(DOWNLOADED), true, "debía intentar el fetch remoto");
});

server.close();
streamService.abortAllStreams();
(await import("../server/db/connection.js")).closeDb();
rmSync(root, { recursive: true, force: true });

if (failed) {
  console.error(`\n${failed} prueba(s) fallaron.`);
  process.exit(1);
}
console.log("\nTodas las pruebas de prioridad de descargas pasaron.");
process.exit(0);
