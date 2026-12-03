<script setup>
import { computed } from "vue";
import { handleThumbnailError } from "../utils/thumbnails.js";
import { formatDuration } from "../utils/quickAccess.js";

const props = defineProps({
  track: { type: Object, required: true },
  index: { type: Number, default: 0 },
});

const emit = defineEmits(["select", "menu"]);

const number = computed(() => String(props.index + 1).padStart(2, "0"));

const subtitle = computed(() =>
  [props.track.artist, props.track.album].filter(Boolean).join(" • "),
);
</script>

<template>
  <button
    class="qa-track"
    type="button"
    :aria-label="`Reproducir ${track.title || 'canción'}`"
    @click="emit('select', track)"
    @contextmenu="emit('menu', $event, track)"
  >
    <span class="qa-track-index">{{ number }}</span>
    <span class="qa-track-cover">
      <img
        :src="track.thumbnail || ''"
        alt=""
        loading="lazy"
        @error="handleThumbnailError($event, track)"
      >
      <span class="qa-play-overlay" aria-hidden="true">
        <svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"></path></svg>
      </span>
    </span>
    <span class="qa-track-info">
      <span class="qa-track-title">{{ track.title || "Sin título" }}</span>
      <span class="qa-track-artist">{{ subtitle }}</span>
    </span>
    <span class="qa-track-meta">
      <span class="qa-duration">{{ formatDuration(track.duration) }}</span>
    </span>
  </button>
</template>
