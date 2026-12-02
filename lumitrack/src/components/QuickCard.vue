<script setup>
import { computed } from "vue";
import { handleThumbnailError } from "../utils/thumbnails.js";
import { BADGE_LABELS, formatDuration } from "../utils/quickAccess.js";

const props = defineProps({
  item: { type: Object, required: true },
  /** "artist" | "album" | "playlist" | "video" */
  variant: { type: String, required: true },
  index: { type: Number, default: 0 },
});

const emit = defineEmits(["select", "detail"]);

const RING_COUNT = 5;

const ringClass = computed(() => `qa-ring-${props.index % RING_COUNT}`);
const badgeLabel = computed(() => BADGE_LABELS[props.item.badge] || "");
const isTop = computed(() => props.item.badge === "top");
const hasDetail = computed(() => props.variant !== "video");

const title = computed(() => props.item.title || "Sin título");
const subtitle = computed(() => {
  const { item, variant } = props;
  if (variant === "artist") return "Artista";
  if (variant === "playlist") return item.creator || "Playlist";
  return item.artist || item.subtitle || "";
});

const duration = computed(() =>
  props.variant === "video" ? formatDuration(props.item.duration) : "",
);

function onContextMenu(event) {
  if (hasDetail.value) emit("detail", event, props.item);
}
</script>

<template>
  <button
    class="qa-card"
    :class="`qa-card--${variant}`"
    type="button"
    :aria-label="`Reproducir ${title}`"
    @click="emit('select', item)"
    @contextmenu="onContextMenu"
  >
    <span class="qa-card-art" :class="variant === 'artist' ? ringClass : ''">
      <span class="qa-card-image">
        <img
          v-if="item.thumbnail"
          :src="item.thumbnail"
          alt=""
          loading="lazy"
          @error="handleThumbnailError($event, item)"
        >
      </span>
      <span v-if="variant === 'artist' && isTop" class="qa-check" aria-hidden="true">
        <svg viewBox="0 0 24 24"><path d="m6 12.5 4 4 8-9"></path></svg>
      </span>
      <span v-if="duration" class="qa-duration-chip">{{ duration }}</span>
      <span v-if="variant !== 'artist'" class="qa-card-play" aria-hidden="true">
        <svg viewBox="0 0 24 24"><path d="M8 5.5v13l11-6.5z"></path></svg>
      </span>
    </span>
    <span class="qa-card-title">{{ title }}</span>
    <span class="qa-card-sub">{{ subtitle }}</span>
    <span v-if="badgeLabel" class="qa-badge" :data-badge="item.badge">{{ badgeLabel }}</span>
  </button>
</template>
