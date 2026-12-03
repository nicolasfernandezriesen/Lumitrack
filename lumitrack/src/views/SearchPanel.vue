<script setup>
import { computed, ref, watch } from "vue";
import SearchResults from "../components/SearchResults.vue";
import {
  SEARCH_FILTERS,
  useCatalogSearch,
} from "../composables/useCatalogSearch.js";
import "../styles/views/search-panel.css";

const props = defineProps({
  open: { type: Boolean, default: false },
  status: { type: String, default: "" },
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
  "update:status",
]);

const panelEl = ref(null);
const resultsRef = ref(null);

const {
  query,
  results,
  activeFilter,
  localStatus,
  setStatus,
  handleInput,
  toggleFilter,
} = useCatalogSearch({ onStatus: (text) => emit("update:status", text) });

const displayStatus = computed(() => props.status || localStatus.value);

function onPanelClick(event) {
  if (event.target === panelEl.value) resultsRef.value?.closeMenu();
}

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) resultsRef.value?.closeMenu();
  },
);

defineExpose({ setStatus, panelEl });
</script>

<template>
  <div
    id="panel"
    ref="panelEl"
    class="top-panel"
    :class="{ hidden: !open }"
    :aria-hidden="!open"
    @click="onPanelClick"
  >
    <h2>Búsqueda</h2>
    <input
      v-model="query"
      class="search-input"
      type="text"
      placeholder="Buscar canción o artista…"
      @input="handleInput"
    >
    <div class="search-filters" role="group" aria-label="Filtrar resultados">
      <button
        v-for="filter in SEARCH_FILTERS"
        :key="filter.id"
        class="search-filter"
        type="button"
        :data-filter="filter.id"
        :aria-pressed="activeFilter === filter.id"
        @click="toggleFilter(filter.id)"
      >
        {{ filter.label }}
      </button>
    </div>
    <p class="search-status">{{ displayStatus }}</p>
    <SearchResults
      ref="resultsRef"
      :results="results"
      @track-selected="emit('track-selected', $event)"
      @track-play-next="emit('track-play-next', $event)"
      @track-download="emit('track-download', $event)"
      @track-remove-download="emit('track-remove-download', $event)"
      @playlist-selected="emit('playlist-selected', $event)"
      @playlist-detail="emit('playlist-detail', $event)"
      @artist-selected="emit('artist-selected', $event)"
      @artist-detail="emit('artist-detail', $event)"
      @album-selected="emit('album-selected', $event)"
      @album-detail="emit('album-detail', $event)"
    />
  </div>
</template>
