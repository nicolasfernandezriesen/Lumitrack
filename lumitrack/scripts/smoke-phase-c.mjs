import { getDb, closeDb } from "../server/db/connection.js";
import { analyzePcmFeatures } from "../server/services/featureExtractionService.js";
import {
  featureDistance,
  similarityBoostFromFeatures,
  scoreCandidate,
} from "../server/services/recommendationService.js";
import * as tracksRepo from "../server/db/repositories/tracksRepository.js";
import * as trackFeaturesRepo from "../server/db/repositories/trackFeaturesRepository.js";
import { ANALYSIS_CACHE_DIR, CACHE_DIR } from "../server/db/paths.js";

const db = getDb();
const version = db.prepare("PRAGMA user_version").get().user_version;
console.log("user_version", version);
console.log("cache dirs", CACHE_DIR, ANALYSIS_CACHE_DIR);

// Señal sintética ~120 BPM a 22050 Hz.
const sampleRate = 22050;
const seconds = 8;
const samples = new Float32Array(sampleRate * seconds);
const bpmTarget = 120;
for (let i = 0; i < samples.length; i += 1) {
  const t = i / sampleRate;
  const beat = Math.sin(2 * Math.PI * (bpmTarget / 60) * t);
  const click = beat > 0.92 ? 1 : 0;
  samples[i] = 0.2 * Math.sin(2 * Math.PI * 220 * t) + 0.8 * click;
}

const features = analyzePcmFeatures(samples, sampleRate);
console.log("pcm features", features);

tracksRepo.upsert({
  videoId: "cPhaseTest1",
  title: "Phase C Seed",
  artist: "Tester",
  genre: "Electronic",
  durationMs: 200000,
});
tracksRepo.upsert({
  videoId: "cPhaseTest2",
  title: "Phase C Close",
  artist: "Tester",
  genre: "Electronic",
  durationMs: 200000,
});
tracksRepo.upsert({
  videoId: "cPhaseTest3",
  title: "Phase C Far",
  artist: "Other",
  genre: "Jazz",
  durationMs: 200000,
});

trackFeaturesRepo.markReady({
  videoId: "cPhaseTest1",
  bpm: 120,
  energy: 0.7,
  bass: 0.4,
  mids: 0.35,
  treble: 0.25,
  lufsI: -12,
});
trackFeaturesRepo.markReady({
  videoId: "cPhaseTest2",
  bpm: 118,
  energy: 0.68,
  bass: 0.42,
  mids: 0.33,
  treble: 0.25,
  lufsI: -13,
});
trackFeaturesRepo.markReady({
  videoId: "cPhaseTest3",
  bpm: 70,
  energy: 0.2,
  bass: 0.7,
  mids: 0.2,
  treble: 0.1,
  lufsI: -22,
});

const seed = trackFeaturesRepo.getByVideoId("cPhaseTest1");
const close = trackFeaturesRepo.getByVideoId("cPhaseTest2");
const far = trackFeaturesRepo.getByVideoId("cPhaseTest3");

console.log("distance close", featureDistance(seed, close));
console.log("distance far", featureDistance(seed, far));
console.log(
  "boost close",
  similarityBoostFromFeatures(seed, close),
  "boost far",
  similarityBoostFromFeatures(seed, far),
);

const affinity = {
  artists: new Map(),
  artistIds: new Map(),
  genres: new Map(),
};
const closeScore = scoreCandidate(
  { videoId: "cPhaseTest2", artist: "Tester", genre: "Electronic" },
  { videoId: "cPhaseTest1", artist: "Tester", genre: "Electronic" },
  affinity,
  1,
  2,
  { seedFeatures: seed, candidateFeatures: close, userProfile: seed },
);
const farScore = scoreCandidate(
  { videoId: "cPhaseTest3", artist: "Other", genre: "Jazz" },
  { videoId: "cPhaseTest1", artist: "Tester", genre: "Electronic" },
  affinity,
  0,
  2,
  { seedFeatures: seed, candidateFeatures: far, userProfile: seed },
);
console.log("score close", closeScore.score, closeScore.breakdown);
console.log("score far", farScore.score, farScore.breakdown);

if (!(closeScore.score > farScore.score)) {
  throw new Error("El candidato cercano debería puntuar más que el lejano");
}

console.log("ok");
closeDb();
