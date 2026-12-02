<script setup>
import ItemContextMenu from "./ItemContextMenu.vue";
import { useContextMenu } from "../composables/useContextMenu.js";
import { handleThumbnailError } from "../utils/thumbnails.js";

defineProps({
  results: { type: Array, default: () => [] },
});

const emit = defineEmits([
  "track-selected",
  "track-play-next",
  "playlist-selected",
  "playlist-detail",
  "artist-selected",
  "artist-detail",
  "album-selected",
  "album-detail",
]);

const { menu, open: openMenu, close: closeMenu } = useContextMenu();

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

function onContextMenu(event, track) {
  if (!hasDetail(track) && !canPlay(track)) return;
  openMenu(
    event,
    track,
    hasDetail(track) ? "Ver detalle" : "Reproducir a continuación",
  );
}

function handleMenuAction(track) {
  if (!track) return;
  if (track.type === "playlist") emit("playlist-detail", track);
  else if (track.type === "artist") emit("artist-detail", track);
  else if (track.type === "album") emit("album-detail", track);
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
