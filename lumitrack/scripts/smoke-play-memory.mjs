import { getDb, closeDb } from "../server/db/connection.js";
import {
  recordPlayEvent,
  classifyPlaySignal,
  listRecentPlayEvents,
} from "../server/services/playMemoryService.js";
import {
  rankCandidates,
  scoreCandidate,
} from "../server/services/recommendationService.js";

const db = getDb();
const version = db.prepare("PRAGMA user_version").get().user_version;
const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
  .all();
console.log("user_version", version);
console.log(
  "tables",
  tables.map((t) => t.name).join(", "),
);

console.log(
  "classify completed 90%",
  classifyPlaySignal({
    listenedMs: 180000,
    durationMs: 200000,
    endedNaturally: false,
  }),
);
console.log(
  "classify skip <20%",
  classifyPlaySignal({ listenedMs: 30000, durationMs: 200000 }),
);
console.log(
  "classify mid 45%",
  classifyPlaySignal({ listenedMs: 90000, durationMs: 200000 }),
);
console.log(
  "classify remove",
  classifyPlaySignal({ reason: "queue_remove" }),
);

const saved = recordPlayEvent({
  track: {
    videoId: "dQw4w9WgXcQ",
    title: "Phase A Test",
    artist: "Lumitrack",
    genre: "Pop",
    duration: 212,
    thumbnail: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
  },
  startedAt: Date.now() - 5000,
  listenedMs: 10000,
  source: "search",
  reason: "skip_next",
});
console.log("saved signal", saved.event.signal, "skipped", saved.event.skipped);

const positive = recordPlayEvent({
  track: {
    videoId: "dQw4w9WgXcQ",
    title: "Phase A Test",
    artist: "Lumitrack",
    genre: "Pop",
    duration: 212,
  },
  listenedMs: 200000,
  source: "manual",
  endedNaturally: true,
  reason: "ended",
});
console.log("positive signal", positive.event.signal);

const remove = recordPlayEvent({
  track: saved.track,
  listenedMs: 0,
  reason: "queue_remove",
  source: "queue_remove",
});
console.log("remove signal", remove.event.signal, "source", remove.event.source);

const ranked = rankCandidates(
  [
    {
      videoId: "aaaaaaaaaaa",
      title: "Other",
      artist: "Other Artist",
      genre: "Rock",
    },
    {
      videoId: "bbbbbbbbbbb",
      title: "Preferred",
      artist: "Lumitrack",
      genre: "Pop",
    },
    {
      videoId: "dQw4w9WgXcQ",
      title: "Excluded",
      artist: "Lumitrack",
      genre: "Pop",
    },
  ],
  { videoId: "seedseedsee", artist: "Lumitrack", genre: "Pop" },
  ["dQw4w9WgXcQ"],
);
console.log(
  "ranked order",
  ranked.map((t) => `${t.title}:${t.recommendationScore}`).join(" > "),
);

const scored = scoreCandidate(
  { videoId: "bbbbbbbbbbb", artist: "Lumitrack", genre: "Pop" },
  { artist: "Lumitrack", genre: "Pop" },
  {
    artists: new Map([["lumitrack", 3]]),
    artistIds: new Map(),
    genres: new Map([["pop", 2]]),
  },
  0,
  2,
);
console.log("score breakdown", scored);

console.log("recent count", listRecentPlayEvents(5).length);
closeDb();
console.log("ok");
