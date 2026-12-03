<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useDownloads } from "../composables/useDownloads.js";
import "../styles/views/playlist-panel.css";

const props = defineProps({
  open: { type: Boolean, default: false },
  history: { type: Array, default: () => [] },
  upcoming: { type: Array, default: () => [] },
});

const emit = defineEmits([
  "play-track",
  "remove",
  "download",
  "remove-download",
  "reorder",
  "close",
]);
const { downloadedIds } = useDownloads();

const listEl = ref(null);
const panelEl = ref(null);
const contextMenu = ref(null);
const previewUpcoming = ref(null);
const dragState = ref(null);

const historyTracks = computed(() => props.history.slice().reverse());
const displayedUpcoming = computed(
  () => previewUpcoming.value || props.upcoming,
);
const isEmpty = computed(
  () => !props.history.length && !props.upcoming.length,
);

function formatDuration(duration) {
  if (!Number.isFinite(duration) || duration < 0) return "";
  const minutes = Math.floor(duration / 60);
  const seconds = Math.floor(duration % 60)
    .toString()
    .padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function closeContextMenu() {
  contextMenu.value = null;
}

/** Solo se descargan canciones (no videos). */
function canDownload(track) {
  return !!track?.videoId && track.type !== "video";
}

function isDownloaded(track) {
  return downloadedIds.value.has(track?.videoId);
}

/** Descarga la canción o, si ya está descargada, quita la descarga. */
function downloadFromMenu() {
  const track = contextMenu.value?.track;
  closeContextMenu();
  if (!track) return;
  emit(isDownloaded(track) ? "remove-download" : "download", track);
}

function openContextMenu(event, track) {
  event.stopPropagation();
  const width = 170;
  const height = canDownload(track) ? 86 : 48;
  const left = Math.min(event.clientX, window.innerWidth - width - 8);
  const top = Math.min(event.clientY, window.innerHeight - height - 8);
  contextMenu.value = {
    track,
    style: {
      left: `${Math.max(8, left)}px`,
      top: `${Math.max(8, top)}px`,
    },
  };
}

function onDocumentPointerDown(event) {
  const dock = document.getElementById("playback-dock");
  const cover = document.getElementById("cover-stack");
  const menu = document.querySelector(".playlist-context-menu");
  const detailModal = document.querySelector(".playlist-detail-overlay");
  if (
    dock?.contains(event.target) ||
    cover?.contains(event.target) ||
    menu?.contains(event.target) ||
    detailModal?.contains(event.target)
  ) {
    if (menu && !menu.contains(event.target) && contextMenu.value) {
      closeContextMenu();
    }
    return;
  }
  if (props.open) emit("close");
  closeContextMenu();
}

function trackIdentity(track) {
  return track?.playlistEntryId || track?.videoId;
}

function onUpcomingPointerDown(event, index, track) {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.setPointerCapture(event.pointerId);
  dragState.value = {
    pointerId: event.pointerId,
    trackId: trackIdentity(track),
    track,
    fromIndex: index,
    startX: event.clientX,
    startY: event.clientY,
    x: event.clientX,
    y: event.clientY,
    active: false,
  };
}

function onUpcomingPointerMove(event) {
  const drag = dragState.value;
  if (!drag || drag.pointerId !== event.pointerId) return;

  if (!drag.active) {
    const movedX = Math.abs(event.clientX - drag.startX);
    const movedY = Math.abs(event.clientY - drag.startY);
    if (movedX < 4 && movedY < 4) return;
    drag.active = true;
    previewUpcoming.value = props.upcoming.slice();
  }
  drag.x = event.clientX;
  drag.y = event.clientY;

  const target = document
    .elementFromPoint(event.clientX, event.clientY)
    ?.closest("[data-upcoming-index]");
  if (!target) return;

  const fromIndex = previewUpcoming.value.findIndex(
    (track) => trackIdentity(track) === drag.trackId,
  );
  const targetIndex = Number(target.dataset.upcomingIndex);
  if (fromIndex < 0 || !Number.isInteger(targetIndex)) return;

  const rect = target.getBoundingClientRect();
  const insertionIndex =
    targetIndex + (event.clientY > rect.top + rect.height / 2 ? 1 : 0);
  const toIndex = Math.max(
    0,
    Math.min(
      previewUpcoming.value.length - 1,
      insertionIndex - (fromIndex < insertionIndex ? 1 : 0),
    ),
  );
  if (fromIndex === toIndex) return;

  const reordered = previewUpcoming.value.slice();
  const [track] = reordered.splice(fromIndex, 1);
  reordered.splice(toIndex, 0, track);
  previewUpcoming.value = reordered;
}

function dragPreviewStyle() {
  const drag = dragState.value;
  if (!drag) return {};
  return {
    left: `${Math.max(8, Math.min(drag.x + 12, window.innerWidth - 228))}px`,
    top: `${Math.max(8, Math.min(drag.y + 12, window.innerHeight - 60))}px`,
  };
}

function finishUpcomingDrag(event, cancelled = false) {
  const drag = dragState.value;
  if (!drag || drag.pointerId !== event.pointerId) return;

  if (!cancelled && drag.active) {
    const toIndex = previewUpcoming.value.findIndex(
      (track) => trackIdentity(track) === drag.trackId,
    );
    if (toIndex >= 0 && toIndex !== drag.fromIndex) {
      emit("reorder", drag.fromIndex, toIndex);
    }
  }

  previewUpcoming.value = null;
  dragState.value = null;
}

function onUpcomingKeyDown(event, index) {
  const toIndex =
    event.key === "ArrowUp"
      ? index - 1
      : event.key === "ArrowDown"
        ? index + 1
        : index;
  if (toIndex === index) return;
  event.preventDefault();
  if (toIndex >= 0 && toIndex < props.upcoming.length) {
    emit("reorder", index, toIndex);
  }
}

function onKeyDown(event) {
  if (event.key === "Escape") closeContextMenu();
}

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) closeContextMenu();
  },
);

watch(
  () => [props.history, props.upcoming],
  () => closeContextMenu(),
);

watch(
  () => props.upcoming,
  () => {
    previewUpcoming.value = null;
    dragState.value = null;
  },
);

onMounted(() => {
  document.addEventListener("pointerdown", onDocumentPointerDown);
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("scroll", closeContextMenu, true);
  window.addEventListener("resize", closeContextMenu);
});

onUnmounted(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown);
  document.removeEventListener("keydown", onKeyDown);
  document.removeEventListener("scroll", closeContextMenu, true);
  window.removeEventListener("resize", closeContextMenu);
});

defineExpose({ listEl, panelEl });
</script>

<template>
  <div id="playlist-panel" ref="panelEl" :aria-hidden="!open">
    <ol id="playlist-list" ref="listEl" aria-label="Canciones siguientes">
      <li v-if="isEmpty" class="playlist-empty">No hay canciones en cola</li>

      <template v-if="historyTracks.length">
        <li class="playlist-section-heading">Escuchadas</li>
        <li
          v-for="(track, index) in historyTracks"
          :key="`h-${track.videoId}-${index}`"
          class="playlist-item"
        >
          <span class="playlist-item-number">{{
            String(index + 1).padStart(2, "0")
          }}</span>
          <button
            type="button"
            class="playlist-item-cover-button"
            :aria-label="`Reproducir ${track.title || 'canción'}`"
            @click="emit('play-track', track)"
          >
            <img
              class="playlist-item-cover"
              :src="track.thumbnail || ''"
              alt=""
              loading="lazy"
            >
          </button>
          <div class="playlist-item-info">
            <span class="playlist-item-title" :title="track.title || 'Sin título'">{{
              track.title || "Sin título"
            }}</span>
            <span
              class="playlist-item-artist"
              :title="track.artist || 'Desconocido'"
              >{{ track.artist || "Desconocido" }}</span
            >
          </div>
          <span class="playlist-item-duration">{{
            formatDuration(track.duration)
          }}</span>
          <button
            type="button"
            class="playlist-item-menu"
            title="Opciones"
            :aria-label="`Opciones para ${track.title || 'canción'}`"
            aria-haspopup="menu"
            @click="openContextMenu($event, track)"
          >
            ⋮
          </button>
        </li>
      </template>

      <template v-if="upcoming.length">
        <li class="playlist-section-heading">A continuación</li>
        <li
          v-for="(track, index) in displayedUpcoming"
          :key="trackIdentity(track)"
          class="playlist-item"
          :class="{
            'is-dragging':
              dragState?.active && trackIdentity(track) === dragState.trackId,
          }"
          :data-upcoming-index="index"
          @pointermove="onUpcomingPointerMove"
          @pointerup="finishUpcomingDrag"
          @pointercancel="(event) => finishUpcomingDrag(event, true)"
        >
          <button
            type="button"
            class="playlist-item-number playlist-item-reorder"
            :aria-label="`Reordenar ${track.title || 'canción'}`"
            title="Arrastrar para reordenar"
            @pointerdown="onUpcomingPointerDown($event, index, track)"
            @keydown="onUpcomingKeyDown($event, index)"
          >
            {{ String(index + 1).padStart(2, "0") }}
          </button>
          <button
            type="button"
            class="playlist-item-cover-button"
            :aria-label="`Reproducir ${track.title || 'canción'}`"
            @click="emit('play-track', track)"
          >
            <img
              class="playlist-item-cover"
              :src="track.thumbnail || ''"
              alt=""
              loading="lazy"
            >
          </button>
          <div class="playlist-item-info">
            <span class="playlist-item-title" :title="track.title || 'Sin título'">{{
              track.title || "Sin título"
            }}</span>
            <span
              class="playlist-item-artist"
              :title="track.artist || 'Desconocido'"
              >{{ track.artist || "Desconocido" }}</span
            >
          </div>
          <span class="playlist-item-duration">{{
            formatDuration(track.duration)
          }}</span>
          <button
            type="button"
            class="playlist-item-menu"
            title="Opciones"
            :aria-label="`Opciones para ${track.title || 'canción'}`"
            aria-haspopup="menu"
            @click="openContextMenu($event, track)"
          >
            ⋮
          </button>
        </li>
      </template>
    </ol>
  </div>

  <Teleport to="body">
    <div
      v-if="dragState?.active"
      class="playlist-drag-preview"
      :style="dragPreviewStyle()"
      aria-hidden="true"
    >
      <img :src="dragState.track.thumbnail || ''" alt="">
      <span>{{ dragState.track.title || "Sin título" }}</span>
    </div>
    <div
      v-if="contextMenu"
      class="playlist-context-menu"
      role="menu"
      :aria-label="`Opciones para ${contextMenu.track.title || 'canción'}`"
      :style="contextMenu.style"
    >
      <button
        type="button"
        class="playlist-context-menu-item"
        role="menuitem"
        @click="
          emit('remove', contextMenu.track.videoId);
          closeContextMenu();
        "
      >
        Quitar canción
      </button>
      <button
        v-if="canDownload(contextMenu.track)"
        type="button"
        class="playlist-context-menu-item"
        role="menuitem"
        @click="downloadFromMenu"
      >
        {{ isDownloaded(contextMenu.track) ? "Quitar descarga" : "Descargar canción" }}
      </button>
    </div>
  </Teleport>
</template>
