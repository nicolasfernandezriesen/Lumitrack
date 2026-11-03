import { closeDb, getDb } from "../server/db/connection.js";
import {
  computeExplorationMetrics,
  explorationParamsFromMetrics,
  sampleExploredRanking,
  blendAffinityMaps,
} from "../server/services/explorationService.js";
import {
  blendAffinities,
  rankCandidates,
  getExplorationStatus,
} from "../server/services/recommendationService.js";
import * as tracksRepo from "../server/db/repositories/tracksRepository.js";
import * as playEventsRepo from "../server/db/repositories/playEventsRepository.js";

getDb();

const lowSkip = computeExplorationMetrics([
  { signal: "positive", artist: "A", source: "recommender" },
  { signal: "positive", artist: "B", source: "recommender" },
  { signal: "positive", artist: "C", source: "manual" },
  { signal: "positive", artist: "D", source: "search" },
]);
const highSkip = computeExplorationMetrics([
  { signal: "negative", artist: "A", source: "recommender" },
  { signal: "negative", artist: "A", source: "recommender" },
  { signal: "soft_negative", artist: "A", source: "related_ytm" },
  { signal: "positive", artist: "A", source: "recommender" },
]);

console.log("metrics lowSkip", lowSkip);
console.log("metrics highSkip", highSkip);

const calm = explorationParamsFromMetrics(lowSkip);
const restless = explorationParamsFromMetrics(highSkip);
console.log("params calm", calm);
console.log("params restless", restless);

if (!(restless.epsilon > calm.epsilon)) {
  throw new Error("Epsilon debería subir con más skips / menos diversidad");
}
if (!(restless.temperature > calm.temperature)) {
  throw new Error("Temperature debería subir con presión de exploración");
}

const short = new Map([
  ["bts", 5],
  ["other", 1],
]);
const long = new Map([
  ["bts", 1],
  ["classic", 4],
]);
const blended = blendAffinityMaps(short, long, 0.7);
console.log("blend bts", blended.get("bts"), "classic", blended.get("classic"));

const affinity = blendAffinities(
  {
    artists: short,
    artistIds: new Map(),
    genres: new Map([["k-pop", 3]]),
  },
  {
    artists: long,
    artistIds: new Map(),
    genres: new Map([["pop", 2]]),
  },
  0.6,
);
console.log("affinity artists", [...affinity.artists.entries()]);

// Sampling: con temperature baja y epsilon 0 debería favorecer el top score.
const scored = [
  { videoId: "aaaaaaaaaaa", title: "Top", recommendationScore: 3 },
  { videoId: "bbbbbbbbbbb", title: "Mid", recommendationScore: 1.5 },
  { videoId: "ccccccccccc", title: "Low", recommendationScore: 0.2 },
];

let topFirst = 0;
for (let i = 0; i < 80; i += 1) {
  const picked = sampleExploredRanking(scored, 1, {
    epsilon: 0,
    temperature: 0.25,
    random: Math.random,
  });
  if (picked[0]?.videoId === "aaaaaaaaaaa") topFirst += 1;
}
console.log("topFirst/80 (expect high)", topFirst);
if (topFirst < 50) {
  throw new Error("Softmax con temperatura baja debería preferir el top score");
}

// Seed DB events to exercise getExplorationStatus.
tracksRepo.upsert({
  videoId: "dPhaseSeed01",
  title: "Seed",
  artist: "Explorer",
  genre: "Pop",
});
playEventsRepo.insert({
  videoId: "dPhaseSeed01",
  startedAt: Date.now() - 1000,
  listenedMs: 180000,
  completed: true,
  skipped: false,
  source: "recommender",
  signal: "positive",
});

const status = getExplorationStatus();
console.log("live exploration status", status);

const ranked = rankCandidates(
  [
    {
      videoId: "dPhaseCand01",
      title: "Cand A",
      artist: "Explorer",
      genre: "Pop",
    },
    {
      videoId: "dPhaseCand02",
      title: "Cand B",
      artist: "Other Band",
      genre: "Rock",
    },
    {
      videoId: "dPhaseCand03",
      title: "Cand C",
      artist: "Third",
      genre: "Jazz",
    },
  ],
  { videoId: "dPhaseSeed01", artist: "Explorer", genre: "Pop" },
  [],
  {
    limit: 3,
    random: () => 0.01,
  },
);
console.log(
  "ranked sources",
  ranked.map((t) => `${t.title}:${t.source}:${t.recommendation?.explorationPick}`),
);
if (!ranked.every((track) => track.source === "recommender")) {
  throw new Error("Las pistas rankeadas deberían marcarse como recommender");
}

console.log("ok");
closeDb();
