<script setup>
import { onMounted, onUnmounted, ref, watch } from "vue";
import Visualizer from "./views/Visualizer.vue";
import NowPlaying from "./views/NowPlaying.vue";
import PlayerControls from "./views/PlayerControls.vue";
import VolumeControl from "./views/VolumeControl.vue";
import FullscreenToggle from "./views/FullscreenToggle.vue";
import PanelActions from "./views/PanelActions.vue";
import SearchPanel from "./views/SearchPanel.vue";
import SettingsPanel from "./views/SettingsPanel.vue";
import PlaylistPanel from "./views/PlaylistPanel.vue";
import PlaylistDetailModal from "./views/PlaylistDetailModal.vue";
import AlbumDetailModal from "./views/AlbumDetailModal.vue";
import ArtistDetailModal from "./views/ArtistDetailModal.vue";
import UpdaterModal from "./views/UpdaterModal.vue";
import QuickAccessModal from "./views/QuickAccessModal.vue";
import ConfirmDialog from "./components/ConfirmDialog.vue";
import { usePlayback } from "./composables/usePlayback.js";
import { useUiShell } from "./composables/useUiShell.js";
import { usePerformance } from "./composables/usePerformance.js";
import { useDownloads } from "./composables/useDownloads.js";
import { getUpdaterApi } from "./services/updaterClient.js";
import { fetchSettings, saveSetting } from "./services/settingsApi.js";
import { recordCollectionPlaySafe } from "./services/quickAccessApi.js";
import { resetAlgorithm } from "./services/algorithmApi.js";
import {
  fetchAlbum,
  fetchArtist,
  fetchPlaylist,
} from "./services/searchApi.js";

const visualizerRef = ref(null);
const searchPanelRef = ref(null);
const playlistPanelRef = ref(null);
const playlistDetailOpen = ref(false);
const playlistDetail = ref(null);
const playlistDetailLoading = ref(false);
const playlistDetailError = ref("");
const albumDetailOpen = ref(false);
const albumDetail = ref(null);
const albumDetailLoading = ref(false);
const albumDetailError = ref("");
const artistDetailOpen = ref(false);
const artistDetail = ref(null);
const artistDetailLoading = ref(false);
const artistDetailError = ref("");
const updaterApi = getUpdaterApi();
const isUpdating = ref(false);
const showFps = ref(false);
const fps = ref(0);
/** Modal de confirmación de "Reiniciar algoritmo" (el switch nunca se persiste). */
const resetConfirmOpen = ref(false);
const resetting = ref(false);
let playlistRequestSequence = 0;
let fpsFrameCount = 0;
let fpsSampleStartedAt = 0;

const {
  searchOpen,
  settingsOpen,
  playlistOpen,
  quickAccessOpen,
  searchStatus,
  toggleSearch,
  toggleSettings,
  togglePlaylist,
  toggleQuickAccess,
  setQuickAccessOpen,
  setPlaylistOpen,
  setSearchStatus,
} = useUiShell();

const toastText = ref("");
let toastTimer = null;

function showToast(text) {
  clearTimeout(toastTimer);
  toastText.value = text;
  toastTimer = setTimeout(() => {
    toastText.value = "";
  }, 4500);
}

const {
  downloadTrack: handleTrackDownload,
  removeTrackDownload: handleTrackRemoveDownload,
  refreshLibrary,
} = useDownloads({ notify: showToast });

/**
 * Avisos de estado (cargando/errores) cuando ningún panel con búsqueda está
 * visible: p. ej. al elegir un artista en el acceso rápido, que se cierra al instante.
 */
watch(searchStatus, (text) => {
  if (!text || searchOpen.value || quickAccessOpen.value) {
    clearTimeout(toastTimer);
    toastText.value = "";
    return;
  }
  showToast(text);
});

const {
  barCount,
  fpsCap,
  barGlow,
  backdropBlur,
  perfProfile,
  isCustomProfile,
  isAutoRecommended,
  applying,
  applyFromSettings,
  setProfile,
  setSetting,
} = usePerformance();

/** Cuenta los frames que dibuja el visualizador (limitados por "Bloquear FPS"). */
function onVisualFrame() {
  if (!showFps.value) return;
  const now = performance.now();
  if (!fpsSampleStartedAt) fpsSampleStartedAt = now;
  fpsFrameCount += 1;
  const elapsed = now - fpsSampleStartedAt;
  if (elapsed >= 500) {
    fps.value = Math.round((fpsFrameCount * 1000) / elapsed);
    fpsFrameCount = 0;
    fpsSampleStartedAt = now;
  }
}

const {
  playlistSnap,
  playbackState,
  progress,
  currentTrack,
  loading,
  handleTrackSelected,
  handlePlaylistSelected: playPlaylistTracks,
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
} = usePlayback({
  getVisualizer: () => visualizerRef.value,
  onVisualFrame,
});

async function handlePlaylistSelected(playlist) {
  const sequence = ++playlistRequestSequence;
  if (!playlist?.playlistId) {
    setSearchStatus("Error: No se pudo identificar la playlist.");
    return;
  }
  setSearchStatus("Cargando playlist…");
  try {
    const details = await fetchPlaylist(
      playlist.playlistId,
      playlist.creator || "",
    );
    if (sequence !== playlistRequestSequence) return;
    if (!details.tracks.length) {
      throw new Error("La playlist no contiene canciones disponibles.");
    }
    setSearchStatus("");
    recordCollectionPlaySafe({
      type: "playlist",
      id: playlist.playlistId,
      title: details.title || playlist.title,
      creator: details.creator || playlist.creator,
      thumbnail: playlist.thumbnail,
    });
    await handlePlaylistPlayback(details.tracks, 0);
  } catch (err) {
    if (sequence !== playlistRequestSequence) return;
    setSearchStatus("Error: " + err.message);
  }
}

async function handleAlbumSelected(album) {
  const sequence = ++playlistRequestSequence;
  if (!album?.albumId) {
    setSearchStatus("Error: No se pudo identificar el álbum.");
    return;
  }
  setSearchStatus("Cargando álbum…");
  try {
    const details = await fetchAlbum(album.albumId);
    if (sequence !== playlistRequestSequence) return;
    if (!details.tracks.length) {
      throw new Error("El álbum no contiene canciones disponibles.");
    }
    setSearchStatus("");
    recordCollectionPlaySafe({
      type: "album",
      id: album.albumId,
      title: details.title || album.title,
      creator: details.creator || album.artist,
      thumbnail: album.thumbnail,
    });
    await handlePlaylistPlayback(details.tracks, 0);
  } catch (err) {
    if (sequence !== playlistRequestSequence) return;
    setSearchStatus("Error: " + err.message);
  }
}

async function loadArtistDetails(artist) {
  if (!artist?.artistId) {
    throw new Error("No se pudo identificar el artista.");
  }
  return fetchArtist(artist.artistId);
}

async function handleArtistSelected(artist) {
  const sequence = ++playlistRequestSequence;
  setSearchStatus("Cargando canciones del artista…");
  try {
    const details = await loadArtistDetails(artist);
    if (sequence !== playlistRequestSequence) return;
    if (!details.tracks.length) {
      throw new Error("El artista no tiene canciones disponibles.");
    }
    setSearchStatus("");
    await handlePlaylistPlayback(details.tracks, 0, {
      suppressRelatedRefill: true,
    });
  } catch (err) {
    if (sequence !== playlistRequestSequence) return;
    setSearchStatus("Error: " + err.message);
  }
}

async function openArtistDetails(artist) {
  const sequence = ++playlistRequestSequence;
  artistDetailOpen.value = true;
  artistDetail.value = { ...artist, tracks: [] };
  artistDetailLoading.value = true;
  artistDetailError.value = "";
  try {
    const details = await loadArtistDetails(artist);
    if (sequence !== playlistRequestSequence) return;
    artistDetail.value = details;
    if (!details.tracks.length) {
      artistDetailError.value = "El artista no tiene canciones disponibles.";
    }
  } catch (err) {
    if (sequence !== playlistRequestSequence) return;
    artistDetailError.value = err.message;
  } finally {
    if (sequence === playlistRequestSequence) {
      artistDetailLoading.value = false;
    }
  }
}

function closeArtistDetails() {
  playlistRequestSequence += 1;
  artistDetailOpen.value = false;
  artistDetailLoading.value = false;
}

async function handleArtistDetailTrackSelected(index) {
  const tracks = artistDetail.value?.tracks;
  if (!tracks?.[index]) return;
  closeArtistDetails();
  setQuickAccessOpen(false);
  await handlePlaylistPlayback(tracks, index, {
    suppressRelatedRefill: true,
  });
}

async function openAlbumDetails(album) {
  const sequence = ++playlistRequestSequence;
  albumDetailOpen.value = true;
  albumDetail.value = { ...album, tracks: [] };
  albumDetailLoading.value = true;
  albumDetailError.value = "";
  if (!album?.albumId) {
    albumDetailError.value = "No se pudo identificar el álbum.";
    albumDetailLoading.value = false;
    return;
  }
  try {
    const details = await fetchAlbum(album.albumId);
    if (sequence !== playlistRequestSequence) return;
    // Conserva datos del resultado de origen (p. ej. la portada).
    albumDetail.value = { ...album, ...details };
    if (!details.tracks.length) {
      albumDetailError.value = "El álbum no contiene canciones disponibles.";
    }
  } catch (err) {
    if (sequence !== playlistRequestSequence) return;
    albumDetailError.value = err.message;
  } finally {
    if (sequence === playlistRequestSequence) {
      albumDetailLoading.value = false;
    }
  }
}

function closeAlbumDetails() {
  playlistRequestSequence += 1;
  albumDetailOpen.value = false;
  albumDetailLoading.value = false;
}

async function handleAlbumDetailTrackSelected(index) {
  const tracks = albumDetail.value?.tracks;
  if (!tracks?.[index]) return;
  const album = albumDetail.value;
  closeAlbumDetails();
  setQuickAccessOpen(false);
  recordCollectionPlaySafe({
    type: "album",
    id: album.albumId,
    title: album.title,
    creator: album.creator || album.artist,
    thumbnail: album.thumbnail,
  });
  await handlePlaylistPlayback(tracks, index);
}

async function openPlaylistDetails(playlist) {
  const sequence = ++playlistRequestSequence;
  playlistDetailOpen.value = true;
  playlistDetail.value = { ...playlist, tracks: [] };
  playlistDetailLoading.value = true;
  playlistDetailError.value = "";
  if (!playlist?.playlistId) {
    playlistDetailError.value = "No se pudo identificar la playlist.";
    playlistDetailLoading.value = false;
    return;
  }
  try {
    const details = await fetchPlaylist(
      playlist.playlistId,
      playlist.creator || "",
    );
    if (sequence !== playlistRequestSequence) return;
    // Conserva datos del resultado de origen (p. ej. la portada).
    playlistDetail.value = { ...playlist, ...details };
    if (!details.tracks.length) {
      playlistDetailError.value = "La playlist no contiene canciones disponibles.";
    }
  } catch (err) {
    if (sequence !== playlistRequestSequence) return;
    playlistDetailError.value = err.message;
  } finally {
    if (sequence === playlistRequestSequence) {
      playlistDetailLoading.value = false;
    }
  }
}

function closePlaylistDetails() {
  playlistRequestSequence += 1;
  playlistDetailOpen.value = false;
  playlistDetailLoading.value = false;
}

async function handlePlaylistDetailTrackSelected(index) {
  const tracks = playlistDetail.value?.tracks;
  if (!tracks?.[index]) return;
  const playlist = playlistDetail.value;
  closePlaylistDetails();
  setQuickAccessOpen(false);
  // Las listas sintéticas (ver más del acceso rápido) no tienen playlistId.
  recordCollectionPlaySafe({
    type: "playlist",
    id: playlist.playlistId,
    title: playlist.title,
    creator: playlist.creator,
    thumbnail: playlist.thumbnail,
  });
  await handlePlaylistPlayback(tracks, index);
}

/** "Ver más" del acceso rápido: reutiliza el modal de detalle de playlist. */
function openSongListDetails({ title, creator, tracks }) {
  playlistRequestSequence += 1;
  playlistDetail.value = { title, creator, tracks, totalDuration: null };
  playlistDetailError.value = tracks.length
    ? ""
    : "No hay canciones disponibles.";
  playlistDetailLoading.value = false;
  playlistDetailOpen.value = true;
}

/** Elegir algo para reproducir en el acceso rápido lo cierra. */
function quickPlay(handler, payload) {
  setQuickAccessOpen(false);
  return handler(payload);
}

async function handlePlaylistPlayback(tracks, startIndex, options = {}) {
  await playPlaylistTracks(tracks, startIndex, options);
}

watch(showFps, (enabled) => {
  fpsFrameCount = 0;
  fpsSampleStartedAt = enabled ? performance.now() : 0;
  fps.value = 0;
});

let fpsToggledByUser = false;

/** Aplica el cambio al instante y lo persiste; revierte si el guardado falla. */
async function toggleFps(enabled) {
  const previous = showFps.value;
  fpsToggledByUser = true;
  showFps.value = enabled;
  try {
    await saveSetting("showFps", enabled);
  } catch (err) {
    console.error(err);
    showFps.value = previous;
  }
}

async function handleSetProfile(name) {
  try {
    await setProfile(name);
  } catch (err) {
    console.error(err);
    setSearchStatus("No se pudo cambiar el perfil de rendimiento.");
  }
}

async function handleSetSetting(key, value) {
  try {
    await setSetting(key, value);
  } catch (err) {
    console.error(err);
    setSearchStatus("No se pudo guardar el ajuste.");
  }
}

function requestAlgorithmReset() {
  resetConfirmOpen.value = true;
}

function cancelAlgorithmReset() {
  if (resetting.value) return;
  resetConfirmOpen.value = false;
}

async function confirmAlgorithmReset() {
  if (resetting.value) return;
  resetting.value = true;
  // La canción que suena no debe registrarse en el historial recién borrado.
  discardActivePlay();
  try {
    await resetAlgorithm();
    resetConfirmOpen.value = false;
    // Abre el acceso rápido (cierra los paneles) ya sin historial.
    setQuickAccessOpen(true);
    showToast("Algoritmo reiniciado.");
  } catch (err) {
    console.error(err);
    resetConfirmOpen.value = false;
    showToast("No se pudo reiniciar el algoritmo.");
  } finally {
    resetting.value = false;
  }
}

async function loadSettings() {
  try {
    const settings = await fetchSettings();
    if (!fpsToggledByUser && typeof settings.showFps === "boolean") {
      showFps.value = settings.showFps;
    }
    await applyFromSettings(settings);
  } catch (err) {
    console.error(err);
  }
}

let touchStartY = null;
let touchStartTarget = null;
let playlistOpenOnStagePointerDown = false;

function onStagePointerDown() {
  playlistOpenOnStagePointerDown = playlistOpen.value;
}

function onStageClick() {
  const shouldOnlyClosePlaylist = playlistOpenOnStagePointerDown;
  playlistOpenOnStagePointerDown = false;
  if (shouldOnlyClosePlaylist) {
    setPlaylistOpen(false);
    return;
  }
  handlePlayButtonClick(playbackState.value);
}

/** Hay un modal a pantalla completa (acceso rápido o detalle) abierto. */
function isModalOpen() {
  return !!document.querySelector(
    ".quick-access-overlay, .playlist-detail-overlay, .confirm-overlay",
  );
}

function onWheel(event) {
  if (isModalOpen()) return;
  const searchEl = searchPanelRef.value?.panelEl;
  if (event.target instanceof Node && searchEl?.contains(event.target)) return;
  const detailModal = document.querySelector(".playlist-detail-modal");
  const artistModal = document.querySelector(".artist-detail-modal");
  if (
    event.target instanceof Node &&
    (detailModal?.contains(event.target) || artistModal?.contains(event.target))
  ) return;

  const listEl = playlistPanelRef.value?.listEl;
  const isOpen = playlistOpen.value;
  const scrolledPlaylist =
    event.target instanceof Node && listEl?.contains(event.target);

  if (isOpen && event.deltaY < 0 && !scrolledPlaylist) {
    setPlaylistOpen(false);
  } else if (!isOpen && event.deltaY > 0) {
    setPlaylistOpen(true);
  }
}

function onTouchStart(event) {
  touchStartY = event.touches[0]?.clientY ?? null;
  touchStartTarget = event.target;
}

function onTouchEnd(event) {
  if (touchStartY === null) return;
  if (isModalOpen()) {
    touchStartY = null;
    touchStartTarget = null;
    return;
  }
  const touchEndY = event.changedTouches[0]?.clientY;
  const isOpen = playlistOpen.value;
  const listEl = playlistPanelRef.value?.listEl;
  const searchEl = searchPanelRef.value?.panelEl;
  const startedInPlaylist =
    touchStartTarget instanceof Node && listEl?.contains(touchStartTarget);
  const startedInSearchPanel =
    touchStartTarget instanceof Node && searchEl?.contains(touchStartTarget);
  const detailModal = document.querySelector(".playlist-detail-modal");
  const artistModal = document.querySelector(".artist-detail-modal");
  const startedInPlaylistDetails =
    touchStartTarget instanceof Node &&
    (detailModal?.contains(touchStartTarget) ||
      artistModal?.contains(touchStartTarget));

  if (
    Number.isFinite(touchEndY) &&
    !startedInPlaylist &&
    !startedInSearchPanel &&
    !startedInPlaylistDetails &&
    ((isOpen && touchEndY - touchStartY > 40) ||
      (!isOpen && touchStartY - touchEndY > 40))
  ) {
    setPlaylistOpen(!isOpen);
  }
  touchStartY = null;
  touchStartTarget = null;
}

onMounted(() => {
  loadSettings();
  // Los menús ofrecen "Quitar descarga" según lo que ya está descargado.
  void refreshLibrary();
  // Acceso rápido: se abre por defecto al iniciar la app.
  setQuickAccessOpen(true);
  window.addEventListener("wheel", onWheel, { passive: true });
  window.addEventListener("touchstart", onTouchStart, { passive: true });
  window.addEventListener("touchend", onTouchEnd, { passive: true });
});

onUnmounted(() => {
  clearTimeout(toastTimer);
  window.removeEventListener("wheel", onWheel);
  window.removeEventListener("touchstart", onTouchStart);
  window.removeEventListener("touchend", onTouchEnd);
});
</script>

<template>
  <div id="stage" @pointerdown="onStagePointerDown" @click="onStageClick">
    <div id="ambient"></div>
    <div id="grain"></div>
    <Visualizer ref="visualizerRef" :bar-count="barCount" />
  </div>

  <section id="playback-dock" aria-label="Reproductor y playlist">
    <NowPlaying
      :track="currentTrack"
      :previous="playlistSnap.previous"
      :next="playlistSnap.next"
      :playlist-open="playlistOpen"
      @cover-ready="applyCoverPalette"
      @toggle-playlist="togglePlaylist()"
      @download="handleTrackDownload"
      @remove-download="handleTrackRemoveDownload"
    >
      <PlayerControls
        :state="playbackState"
        :progress="progress"
        :has-current="!!playlistSnap.current"
        :has-next="playlistSnap.hasNext"
        @play-click="handlePlayButtonClick"
        @prev="handlePrevClick()"
        @next="handleNextClick()"
        @seek="seek"
      />
      <VolumeControl
        @volume-change="setVolume"
        @mute-change="(muted, volume) => setVolume(volume, muted)"
      />
      <FullscreenToggle />
    </NowPlaying>

    <PlaylistPanel
      ref="playlistPanelRef"
      :open="playlistOpen"
      :history="playlistSnap.history"
      :upcoming="playlistSnap.upcoming"
      @play-track="handleTrackSelected"
      @remove="removeTrack"
      @download="handleTrackDownload"
      @remove-download="handleTrackRemoveDownload"
      @reorder="reorderUpcoming"
      @close="setPlaylistOpen(false)"
    />
  </section>

  <PanelActions
    :quick-access-open="quickAccessOpen"
    :search-open="searchOpen"
    :settings-open="settingsOpen"
    @toggle-quick-access="toggleQuickAccess()"
    @toggle-search="toggleSearch()"
    @toggle-settings="toggleSettings()"
  />

  <SearchPanel
    ref="searchPanelRef"
    :open="searchOpen"
    :status="searchStatus"
    @update:status="setSearchStatus"
    @track-selected="handleTrackSelected"
    @track-play-next="handleTrackPlayNext"
    @track-download="handleTrackDownload"
    @track-remove-download="handleTrackRemoveDownload"
    @playlist-selected="handlePlaylistSelected"
    @playlist-detail="openPlaylistDetails"
    @artist-selected="handleArtistSelected"
    @artist-detail="openArtistDetails"
    @album-selected="handleAlbumSelected"
    @album-detail="openAlbumDetails"
  />

  <QuickAccessModal
    :open="quickAccessOpen"
    :status="searchStatus"
    :detail-open="playlistDetailOpen || albumDetailOpen || artistDetailOpen"
    @close="setQuickAccessOpen(false)"
    @update:status="setSearchStatus"
    @track-selected="quickPlay(handleTrackSelected, $event)"
    @track-play-next="handleTrackPlayNext"
    @track-download="handleTrackDownload"
    @track-remove-download="handleTrackRemoveDownload"
    @playlist-selected="quickPlay(handlePlaylistSelected, $event)"
    @playlist-detail="openPlaylistDetails"
    @artist-selected="quickPlay(handleArtistSelected, $event)"
    @artist-detail="openArtistDetails"
    @album-selected="quickPlay(handleAlbumSelected, $event)"
    @album-detail="openAlbumDetails"
    @show-more="openSongListDetails"
  />

  <PlaylistDetailModal
    :open="playlistDetailOpen"
    :playlist="playlistDetail"
    :loading="playlistDetailLoading"
    :error="playlistDetailError"
    @close="closePlaylistDetails"
    @play-track="handlePlaylistDetailTrackSelected"
  />

  <AlbumDetailModal
    :open="albumDetailOpen"
    :album="albumDetail"
    :loading="albumDetailLoading"
    :error="albumDetailError"
    @close="closeAlbumDetails"
    @play-track="handleAlbumDetailTrackSelected"
  />

  <ArtistDetailModal
    :open="artistDetailOpen"
    :artist="artistDetail"
    :loading="artistDetailLoading"
    :error="artistDetailError"
    @close="closeArtistDetails"
    @play-track="handleArtistDetailTrackSelected"
  />

  <SettingsPanel
    :open="settingsOpen"
    :show-fps="showFps"
    :perf-profile="perfProfile"
    :is-custom-profile="isCustomProfile"
    :is-auto-recommended="isAutoRecommended"
    :applying-profile="applying"
    :fps-cap="fpsCap"
    :bar-count="barCount"
    :bar-glow="barGlow"
    :backdrop-blur="backdropBlur"
    :reset-confirm-open="resetConfirmOpen"
    @toggle-fps="toggleFps"
    @set-profile="handleSetProfile"
    @set-setting="handleSetSetting"
    @request-reset="requestAlgorithmReset"
  />

  <ConfirmDialog
    :open="resetConfirmOpen"
    title="Reiniciar algoritmo"
    message="¿Estás seguro de reiniciar el algoritmo? Se eliminará todo tu historial de escuchadas y las recomendaciones volverán a empezar desde cero. Al confirmar esta acción no habrá manera de deshacerla."
    confirm-label="Confirmar"
    cancel-label="Cancelar"
    :busy="resetting"
    @confirm="confirmAlgorithmReset"
    @cancel="cancelAlgorithmReset"
  />

  <div v-if="showFps" id="fps-counter" aria-label="Fotogramas por segundo">
    FPS: {{ fps }}
  </div>
  <div id="loading-indicator" :class="{ active: loading }">
    <span class="spinner"></span><span>Cargando audio…</span>
  </div>
  <div v-if="toastText" id="app-toast" role="status" aria-live="polite">
    {{ toastText }}
  </div>
  <div id="status">
    {{ isUpdating ? "Actualizando..." : "Beta V.0.7.0" }}
  </div>

  <UpdaterModal
    v-if="updaterApi"
    :api="updaterApi"
    @update-status="isUpdating = $event"
  />
</template>
