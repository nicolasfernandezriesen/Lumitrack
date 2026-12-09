import { onMounted, onUnmounted, shallowRef, ref } from "vue";
import { createAudioEngine, PlaybackState } from "../services/audioEngine.js";
import { createPlaylistController } from "../services/playlist.js";
import { createMediaKeys } from "../services/mediaKeys.js";
import {
  extractDominantColor,
  complementary,
} from "../services/colorExtractor.js";
import { recordPlayEventSafe } from "../services/playMemoryApi.js";
import { useUiShell } from "./useUiShell.js";
import { usePerformance } from "./usePerformance.js";

const APP_NAME = "Lumitrack";
const IDLE_TITLE = `${APP_NAME} — Visualizador audiorreactivo`;
const MUSIC_NOTE = "\u{1F3B5}\uFE0E";
const PREV_RESTART_SECONDS = 10;

const emptySnapshot = {
  current: null,
  previous: null,
  next: null,
  history: [],
  upcoming: [],
  hasPrevious: false,
  hasNext: false,
};

/**
 * Orquestación de reproducción + playlist (paridad con el antiguo main.js).
 * Fase A: instrumenta señales locales hacia SQLite vía /api/play-events.
 * @param {{
 *   getVisualizer: () => { setLevels: Function, applyPalette: Function } | null,
 *   onVisualFrame?: () => void,
 * }} options
 */
export function usePlayback({ getVisualizer, onVisualFrame }) {
  const { setPlaylistOpen, setSearchStatus } = useUiShell();
  const { barCount, bindAudioEngine, bindPlaylist } = usePerformance();

  const playlistSnap = shallowRef({ ...emptySnapshot });
  const playbackState = ref(PlaybackState.IDLE);
  const progress = shallowRef({
    currentTime: 0,
    duration: 0,
    bufferedStart: 0,
    bufferedEnd: 0,
  });
  const currentTrack = shallowRef(null);
  const loading = ref(false);

  let currentTrackTitle = "";
  let autoAdvanceToken = 0;
  let playlist = null;
  let audioEngine = null;
  let mediaKeys = null;
  /** @type {{ track: object, startedAt: number } | null} */
  let activePlaySession = null;

  function syncDocumentTitle(state) {
    const playing = state === PlaybackState.PLAYING && currentTrackTitle;
    document.title = playing
      ? `${APP_NAME} — ${currentTrackTitle} ${MUSIC_NOTE}`
      : IDLE_TITLE;
  }

  function applyCoverPalette(imgEl) {
    const visualizer = getVisualizer?.();
    if (!visualizer) return;
    const dominant = extractDominantColor(imgEl);
    if (!dominant) return;
    visualizer.applyPalette(dominant, complementary(dominant));
  }

  function listenedMsFromEngine() {
    const fromEngine = audioEngine?.getCurrentTime?.();
    if (Number.isFinite(fromEngine) && fromEngine >= 0) {
      return Math.round(fromEngine * 1000);
    }
    const fromProgress = progress.value?.currentTime;
    if (Number.isFinite(fromProgress) && fromProgress >= 0) {
      return Math.round(fromProgress * 1000);
    }
    return 0;
  }

  function finalizeActivePlay({
    endedNaturally = false,
    reason = "replaced",
  } = {}) {
    const session = activePlaySession;
    activePlaySession = null;
    if (!session?.track?.videoId) return;

    const durationSec = Number.isFinite(session.track.duration)
      ? session.track.duration
      : Number.isFinite(progress.value?.duration)
        ? progress.value.duration
        : null;
    const track =
      durationSec != null && !Number.isFinite(session.track.duration)
        ? { ...session.track, duration: durationSec }
        : session.track;

    recordPlayEventSafe({
      track,
      startedAt: session.startedAt,
      listenedMs: listenedMsFromEngine(),
      source: track.source || "manual",
      endedNaturally,
      reason,
    });
  }

  /**
   * Descarta la sesión de escucha en curso sin registrarla (reinicio del
   * algoritmo: la canción que suena no debe entrar al historial recién borrado).
   */
  function discardActivePlay() {
    activePlaySession = null;
  }

  async function playTrack(track) {
    if (!track?.videoId || !audioEngine) return;
    if (
      activePlaySession?.track?.videoId &&
      activePlaySession.track.videoId !== track.videoId
    ) {
      finalizeActivePlay({ reason: "replaced" });
    }

    const visualizer = getVisualizer?.();
    currentTrackTitle = track.title?.trim() || "";
    currentTrack.value = track;
    syncDocumentTitle(PlaybackState.PLAYING);
    mediaKeys?.setMetadata({
      title: track.title || "",
      artist: track.artist || "",
      artworkUrl: track.thumbnail || "",
    });
    loading.value = true;
    progress.value = { currentTime: 0, duration: 0, bufferedEnd: 0 };
    activePlaySession = {
      track,
      startedAt: Date.now(),
    };

    try {
      await audioEngine.play(track.videoId, (levels, opts) => {
        visualizer?.setLevels?.(levels, opts);
        onVisualFrame?.();
      });
    } catch (err) {
      console.error("No se pudo reproducir:", err);
      activePlaySession = null;
      currentTrackTitle = "";
      mediaKeys?.clear();
      syncDocumentTitle(PlaybackState.IDLE);
      setSearchStatus("No se pudo reproducir este track.");
    } finally {
      loading.value = false;
    }
  }

  async function handleTrackSelected(track) {
    autoAdvanceToken += 1;
    finalizeActivePlay({ reason: "replaced" });
    const tagged = {
      ...track,
      source: track?.source || "manual",
    };
    await playlist.playFromSelection(tagged);
    await playTrack(playlist.snapshot().current || tagged);
  }

  async function handlePlaylistSelected(tracks, startIndex = 0, options = {}) {
    const seed = tracks?.[startIndex];
    if (!seed?.videoId) return;
    autoAdvanceToken += 1;
    finalizeActivePlay({ reason: "replaced" });
    await playlist.playPlaylist(tracks, startIndex, options);
    setPlaylistOpen(true);
    await playTrack(playlist.snapshot().current || seed);
  }

  async function handleTrackPlayNext(track) {
    const snapshot = playlist.snapshot();
    if (!snapshot.current) {
      await handleTrackSelected({
        ...track,
        source: track?.source || "play_next",
      });
      return;
    }
    if (snapshot.current.videoId === track.videoId) {
      setSearchStatus("Esta canción ya está sonando.");
      return;
    }

    playlist.playNext({
      ...track,
      source: track?.source || "play_next",
    });
    setSearchStatus(
      `“${track.title || "La canción"}” se reproducirá a continuación.`,
    );
  }

  async function handleTrackEnded() {
    const token = ++autoAdvanceToken;
    finalizeActivePlay({ endedNaturally: true, reason: "ended" });
    const next = await playlist.goNext();
    if (token !== autoAdvanceToken) return;
    if (next) await playTrack(next);
  }

  async function handleNextClick() {
    const snap = playlist.snapshot();
    if (!snap.current) return;
    autoAdvanceToken += 1;
    finalizeActivePlay({ reason: "skip_next" });
    const next = await playlist.goNext();
    if (next) {
      await playTrack(next);
      return;
    }
    setSearchStatus("No hay una canción siguiente todavía.");
  }

  async function handlePrevClick() {
    const snap = playlist.snapshot();
    if (!snap.current) return;

    const elapsed = audioEngine.getCurrentTime();
    const engineState = audioEngine.currentState();
    const canRestart =
      engineState === PlaybackState.PLAYING ||
      engineState === PlaybackState.PAUSED ||
      engineState === PlaybackState.ENDED;

    if (elapsed > PREV_RESTART_SECONDS && canRestart) {
      await audioEngine.replay();
      return;
    }

    if (snap.hasPrevious) {
      autoAdvanceToken += 1;
      finalizeActivePlay({ reason: "skip_prev" });
      const prev = playlist.goPrevious();
      if (prev) {
        await playTrack(prev);
        return;
      }
    }

    if (canRestart) await audioEngine.replay();
  }

  function handlePlayButtonClick(state = playbackState.value) {
    if (state === PlaybackState.PLAYING) {
      audioEngine.pause();
    } else if (state === PlaybackState.PAUSED) {
      audioEngine.resume();
    } else if (state === PlaybackState.ENDED) {
      audioEngine.replay();
    }
  }

  function handleMediaPlay() {
    const state = audioEngine.currentState();
    if (state === PlaybackState.PAUSED) audioEngine.resume();
    else if (state === PlaybackState.ENDED) audioEngine.replay();
  }

  function handleMediaPause() {
    if (audioEngine.currentState() === PlaybackState.PLAYING) {
      audioEngine.pause();
    }
  }

  function setVolume(volume, muted) {
    audioEngine?.setVolume(volume, muted);
  }

  function seek(seconds) {
    void audioEngine?.seek(seconds);
  }

  function removeTrack(videoId) {
    const result = playlist?.removeTrack(videoId);
    if (result?.removedFromUpcoming && result.removedTrack?.videoId) {
      recordPlayEventSafe({
        track: result.removedTrack,
        startedAt: Date.now(),
        listenedMs: 0,
        source: "queue_remove",
        endedNaturally: false,
        reason: "queue_remove",
      });
    }
  }

  function reorderUpcoming(fromIndex, toIndex) {
    return playlist?.reorderUpcoming(fromIndex, toIndex);
  }

  onMounted(() => {
    playlist = createPlaylistController();
    bindPlaylist(playlist);
    playlist.subscribe((snap) => {
      playlistSnap.value = snap;
    });

    mediaKeys = createMediaKeys({
      onPlay: () => handleMediaPlay(),
      onPause: () => handleMediaPause(),
      onPlayPause: () => handlePlayButtonClick(audioEngine.currentState()),
      onPreviousTrack: () => {
        void handlePrevClick();
      },
      onNextTrack: () => {
        void handleNextClick();
      },
      onStop: () => handleMediaPause(),
    });

    audioEngine = createAudioEngine({
      barCount: barCount.value,
      onError: (message) => setSearchStatus(message),
      onStateChange: (state) => {
        playbackState.value = state;
        mediaKeys.setPlaybackState(state);
        syncDocumentTitle(state);
        if (state === PlaybackState.ENDED) void handleTrackEnded();
      },
      onProgress: (next) => {
        progress.value = next;
        mediaKeys.setPositionState({
          duration: next.duration,
          position: next.currentTime,
        });
      },
    });
    bindAudioEngine(audioEngine);

    mediaKeys.init();
  });

  onUnmounted(() => {
    finalizeActivePlay({ reason: "replaced" });
    document.title = IDLE_TITLE;
  });

  return {
    barCount,
    PlaybackState,
    playlistSnap,
    playbackState,
    progress,
    currentTrack,
    loading,
    handleTrackSelected,
    handlePlaylistSelected,
    handleTrackPlayNext,
    handlePlayButtonClick,
    handlePrevClick,
    handleNextClick,
    setVolume,
    seek,
    removeTrack,
    reorderUpcoming,
    applyCoverPalette,
    discardActivePlay,
  };
}
