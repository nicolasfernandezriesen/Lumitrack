/**
 * Verifica la descarga de canciones y la biblioteca local: validación de la
 * entrada, argumentos de ffmpeg (metadatos + portada), listado desde disco,
 * rutas HTTP y que el desinstalador borre siempre las descargas.
 * No usa red salvo con LUMITRACK_TEST_NETWORK=1 (descarga real de una canción).
 * Uso: node scripts/test-downloads.mjs
 */
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

const root = mkdtempSync(path.join(tmpdir(), "lumitrack-downloads-"));
const downloadsDir = path.join(root, "downloads");
process.env.LUMITRACK_DATA_DIR = path.join(root, "data");
process.env.LUMITRACK_DOWNLOADS_DIR = downloadsDir;

const service = await import("../server/services/downloadService.js");
const { default: downloadRoutes } = await import("../server/routes/downloadRoutes.js");

const A = "aaaaaaaaaaa";
const B = "bbbbbbbbbbb";
const C = "ccccccccccc";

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

// PNG mínimo de 1x1 (las portadas se sirven según sus primeros bytes).
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function seed(videoId, { title, downloadedAt, audio = true, cover = false, meta = true }) {
  mkdirSync(downloadsDir, { recursive: true });
  if (audio) writeFileSync(path.join(downloadsDir, `${videoId}.m4a`), "audio");
  if (cover) writeFileSync(path.join(downloadsDir, `${videoId}.cover`), PNG);
  if (meta) {
    writeFileSync(
      path.join(downloadsDir, `${videoId}.json`),
      JSON.stringify({
        videoId,
        title,
        artist: "Artista",
        album: "Álbum",
        duration: 200,
        thumbnail: "https://i.ytimg.com/vi/x/hqdefault.jpg",
        downloadedAt,
      }),
    );
  }
}

await check("normaliza y valida la entrada", () => {
  assert.throws(() => service.normalizeDownloadInput({ videoId: "corto" }), {
    status: 400,
  });
  assert.throws(() => service.normalizeDownloadInput(null), { status: 400 });

  const input = service.normalizeDownloadInput({
    videoId: A,
    title: "  Canción\r\nnueva \0 ",
    artist: "x".repeat(500),
    duration: 200.4,
    thumbnail: "https://lh3.googleusercontent.com/abc=w544",
  });
  assert.equal(input.title, "Canción nueva");
  assert.equal(input.artist.length, 200);
  assert.equal(input.duration, 200);
  assert.equal(input.thumbnail, "https://lh3.googleusercontent.com/abc=w544");
  assert.equal(input.album, null);

  const untitled = service.normalizeDownloadInput({ videoId: A });
  assert.equal(untitled.title, "Sin título");
});

await check("solo acepta portadas https de hosts de YouTube", () => {
  for (const thumbnail of [
    "http://i.ytimg.com/vi/x/hq.jpg",
    "https://evil.example.com/a.jpg",
    "https://ytimg.com.evil.example/a.jpg",
    "file:///C:/secreto.png",
    "/api/downloads/x/cover",
  ]) {
    assert.equal(
      service.normalizeDownloadInput({ videoId: A, thumbnail }).thumbnail,
      null,
      thumbnail,
    );
  }
});

await check("ffmpeg recibe metadatos y portada incrustada", () => {
  const meta = {
    videoId: A,
    title: 'Un "título" raro',
    artist: "Artista",
    album: "Álbum",
    genre: null,
  };
  const args = service.buildFfmpegArgs({
    input: "in.m4a",
    cover: "cover.img",
    output: "out.m4a",
    reencode: false,
    meta,
  });
  const has = (...seq) =>
    args.some((_, i) => seq.every((value, j) => args[i + j] === value));
  assert.ok(has("-metadata", 'title=Un "título" raro'));
  assert.ok(has("-metadata", "artist=Artista"));
  assert.ok(has("-metadata", "album=Álbum"));
  assert.ok(!args.some((arg) => arg.startsWith("genre=")));
  assert.ok(has("-c:a", "copy"));
  assert.ok(has("-disposition:v:0", "attached_pic"));
  assert.equal(args.at(-1), "out.m4a");

  const noCover = service.buildFfmpegArgs({
    input: "in.webm",
    cover: null,
    output: "out.m4a",
    reencode: true,
    meta,
  });
  assert.ok(noCover.includes("aac"));
  assert.ok(!noCover.includes("attached_pic"));
});

await check("la biblioteca está vacía sin carpeta de descargas", async () => {
  assert.deepEqual(await service.listDownloads(), []);
});

await check("lista solo descargas completas, la más reciente primero", async () => {
  seed(A, { title: "Vieja", downloadedAt: 1000, cover: true });
  seed(B, { title: "Nueva", downloadedAt: 3000 });
  seed(C, { title: "Sin audio", downloadedAt: 2000, audio: false });
  seed("ddddddddddd", { title: "Sin json", downloadedAt: 0, meta: false });

  const items = await service.listDownloads();
  assert.deepEqual(
    items.map((item) => item.title),
    ["Nueva", "Vieja"],
  );
  const [recent, old] = items;
  assert.equal(recent.type, "song");
  assert.equal(recent.artist, "Artista");
  assert.equal(recent.album, "Álbum");
  assert.match(old.thumbnail, new RegExp(`^/api/downloads/${A}/cover`));
  assert.equal(old.thumbnailCandidates.length, 2);
  assert.match(recent.thumbnail, /^https:\/\/i\.ytimg\.com\//);
});

await check("localAudioPath solo existe para descargas completas", () => {
  assert.equal(service.localAudioPath(A), path.join(downloadsDir, `${A}.m4a`));
  assert.equal(service.localAudioPath(C), null);
  assert.equal(service.localAudioPath("ddddddddddd"), null);
  assert.equal(service.localAudioPath("../../etc/passwd"), null);
});

await check("sniffImageType reconoce las portadas por sus bytes", () => {
  assert.equal(service.sniffImageType(PNG), "image/png");
  assert.equal(service.sniffImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(
    service.sniffImageType(Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1")),
    "image/webp",
  );
  assert.equal(service.sniffImageType(Buffer.from("<html>")), null);
});

const app = express();
app.use(express.json({ limit: "32kb" }));
app.use("/api", downloadRoutes);
const server = await new Promise((resolve) => {
  const s = app.listen(0, "127.0.0.1", () => resolve(s));
});
const base = `http://127.0.0.1:${server.address().port}/api`;

await check("GET /api/downloads devuelve la biblioteca", async () => {
  const res = await fetch(`${base}/downloads`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.total, 2);
  assert.equal(data.items[0].videoId, B);
});

await check("POST /api/downloads rechaza pedidos inválidos", async () => {
  const post = (body) =>
    fetch(`${base}/downloads`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  assert.equal((await post({})).status, 400);
  assert.equal((await post({ track: { videoId: "x" } })).status, 400);
});

await check("POST /api/downloads de una canción ya descargada no la repite", async () => {
  const res = await fetch(`${base}/downloads`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ track: { videoId: A, title: "Vieja" } }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.status, "exists");
  assert.equal(data.item.videoId, A);
});

await check("GET /api/downloads/:id/cover sirve la portada guardada", async () => {
  const res = await fetch(`${base}/downloads/${A}/cover`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
  assert.equal((await fetch(`${base}/downloads/${B}/cover`)).status, 404);
  assert.equal((await fetch(`${base}/downloads/no-valido/cover`)).status, 404);
});

await check("DELETE /api/downloads/:id quita la descarga", async () => {
  const del = (id) => fetch(`${base}/downloads/${id}`, { method: "DELETE" });

  assert.equal((await del("no-valido")).status, 400);
  assert.equal((await del("zzzzzzzzzzz")).status, 404);

  const res = await del(A);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { removed: true, deferred: false });
  for (const ext of ["m4a", "json", "cover"]) {
    assert.equal(existsSync(path.join(downloadsDir, `${A}.${ext}`)), false, ext);
  }
  assert.equal(service.localAudioPath(A), null);
  assert.deepEqual(
    (await service.listDownloads()).map((item) => item.videoId),
    [B],
  );
  // Quitar una descarga no toca las demás.
  assert.ok(service.localAudioPath(B));
  assert.equal((await del(A)).status, 404);
});

if (process.env.LUMITRACK_TEST_NETWORK === "1") {
  await check("descarga real: audio, metadatos y portada", async () => {
    const result = await service.downloadSong({
      videoId: "dQw4w9WgXcQ",
      title: "Never Gonna Give You Up",
      artist: "Rick Astley",
      thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
    });
    assert.equal(result.status, "downloaded");
    assert.ok(service.localAudioPath("dQw4w9WgXcQ"));
    assert.ok(service.hasCover("dQw4w9WgXcQ"));
  });
}

await check("el desinstalador borra siempre las descargas", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const nsh = readFileSync(path.join(here, "../../installer/build/installer.nsh"), "utf8");
  const unInstall = nsh.slice(nsh.indexOf("!macro customUnInstall"));

  const removeAt = unInstall.indexOf("!insertmacro LumitrackRemoveDownloads");
  const keepBranchAt = unInstall.indexOf('$LumitrackKeepUserData == "1"');
  assert.ok(removeAt > 0, "falta borrar las descargas");
  assert.ok(keepBranchAt > removeAt, "el borrado de descargas no puede depender del casillero");
  assert.match(nsh, /!macro LumitrackRemoveDownloads DIR\s+RMDir \/r "\$\{DIR\}\\downloads"/);

  // Con el casillero marcado solo se conserva la base SQLite.
  const keepMacro = nsh.slice(
    nsh.indexOf("!macro LumitrackKeepOnlyDatabase"),
    nsh.indexOf("!macro LumitrackRemoveDownloads"),
  );
  assert.ok(keepMacro.includes("lumitrack.db"));
  assert.ok(!keepMacro.includes("downloads"));
});

server.close();
rmSync(root, { recursive: true, force: true });

if (failed) {
  console.error(`\n${failed} prueba(s) fallaron.`);
  process.exit(1);
}
console.log("\nTodas las pruebas de descargas pasaron.");
