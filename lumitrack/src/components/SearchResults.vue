<script setup>
import ItemContextMenu from "./ItemContextMenu.vue";
import { useContextMenu } from "../composables/useContextMenu.js";
import { useDownloads } from "../composables/useDownloads.js";
import { handleThumbnailError } from "../utils/thumbnails.js";

defineProps({
  results: { type: Array, default: () => [] },
});

const emit = defineEmits([
  "track-selected",
  "track-play-next",
  "track-download",
  "track-remove-download",
  "playlist-selected",
  "playlist-detail",
  "artist-selected",
  "artist-detail",
  "album-selected",
  "album-detail",
]);

const { menu, open: openMenu, close: closeMenu } = useContextMenu();
const { downloadedIds } = useDownloads();

function canPlay(track) {
  return track.type === "song" || track.type === "video";
}

function hasDetail(track) {
  return (
    track.type === "playlist" || track.type === "artist" || track.type === "album"
  );
}

function resultKey(track) {
  return (
    track.videoId ||
    track.albumId ||
    track.playlistId ||
    track.artistId ||
    track.title
  );
}

function selectResult(track) {
  if (track.type === "playlist") emit("playlist-selected", track);
  else if (track.type === "artist") emit("artist-selected", track);
  else if (track.type === "album") emit("album-selected", track);
  else if (canPlay(track)) {
    emit("track-selected", { ...track, source: "search" });
  }
}

const PLAY_NEXT_ENTRY = { id: "play-next", label: "Reproducir a continuación" };
const DOWNLOAD_ENTRY = { id: "download", label: "Descargar canción" };
const REMOVE_DOWNLOAD_ENTRY = { id: "remove-download", label: "Quitar descarga" };

/** Por ahora solo se descargan canciones (no videos, álbumes, playlists ni artistas). */
function canDownload(track) {
  return track.type === "song" && !!track.videoId;
}

function onContextMenu(event, track) {
  if (!hasDetail(track) && !canPlay(track)) return;
  if (hasDetail(track)) {
    openMenu(event, track, "Ver detalle");
    return;
  }
  if (!canDownload(track)) {
    openMenu(event, track, [PLAY_NEXT_ENTRY]);
    return;
  }
  // Si ya está descargada, la opción pasa a ser quitar la descarga.
  openMenu(event, track, [
    PLAY_NEXT_ENTRY,
    downloadedIds.value.has(track.videoId)
      ? REMOVE_DOWNLOAD_ENTRY
      : DOWNLOAD_ENTRY,
  ]);
}

function handleMenuAction(track, entryId) {
  if (!track) return;
  if (track.type === "playlist") emit("playlist-detail", track);
  else if (track.type === "artist") emit("artist-detail", track);
  else if (track.type === "album") emit("album-detail", track);
  else if (entryId === DOWNLOAD_ENTRY.id) emit("track-download", track);
  else if (entryId === REMOVE_DOWNLOAD_ENTRY.id) {
    emit("track-remove-download", track);
  }
  else emit("track-play-next", { ...track, source: "play_next" });
  closeMenu();
}

defineExpose({ closeMenu });
</script>

<template>
  <div class="results-list">
    <button
      v-for="track in results"
      :key="resultKey(track)"
      class="result-item"
      type="button"
      @click="selectResult(track)"
      @contextmenu="onContextMenu($event, track)"
    >
      <img
        :src="track.thumbnail || ''"
        alt=""
        loading="lazy"
        @error="handleThumbnailError($event, track)"
      >
      <div class="result-info">
        <div class="result-title">{{ track.title || "Sin título" }}</div>
        <div class="result-artist">{{ track.artist || track.subtitle || "" }}</div>
      </div>
    </button>
  </div>

  <ItemContextMenu :menu="menu" @select="handleMenuAction" />
</template>
