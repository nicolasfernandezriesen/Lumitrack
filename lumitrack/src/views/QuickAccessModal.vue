<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from "vue";
import ItemContextMenu from "../components/ItemContextMenu.vue";
import QuickCard from "../components/QuickCard.vue";
import QuickTrackRow from "../components/QuickTrackRow.vue";
import SearchResults from "../components/SearchResults.vue";
import {
  SEARCH_FILTERS,
  useCatalogSearch,
} from "../composables/useCatalogSearch.js";
import { useContextMenu } from "../composables/useContextMenu.js";
import { useDownloads } from "../composables/useDownloads.js";
import {
  fetchQuickAccess,
  getCachedQuickAccess,
} from "../services/quickAccessApi.js";
import "../styles/views/quick-access-modal.css";

const props = defineProps({
  open: { type: Boolean, default: false },
  /** Estado global de búsqueda/carga (App.vue). */
  status: { type: String, default: "" },
  /** Hay un modal de detalle encima: ESC debe cerrar solo ese. */
  detailOpen: { type: Boolean, default: false },
});

const emit = defineEmits([
  "close",
  "update:status",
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
  "show-more",
]);

const PREVIEW_COUNT = 5;

const data = shallowRef(getCachedQuickAccess());
const loading = ref(false);
const refreshing = ref(false);
const error = ref("");
const searchInput = ref(null);
const resultsRef = ref(null);
let loadSequence = 0;
let pressedOnOverlay = false;

const {
  query,
  results,
  activeFilter,
  localStatus,
  setStatus,
  handleInput,
  toggleFilter,
  reset: resetSearch,
} = useCatalogSearch({ onStatus: (text) => emit("update:status", text) });

const { menu, open: openMenu, close: closeMenu } = useContextMenu();
const { library, downloadedIds, refreshLibrary } = useDownloads();

const isSearching = computed(() => query.value.trim().length > 0);
const displayStatus = computed(() => props.status || localStatus.value);

const sections = computed(() => data.value?.sections || {});
const recommended = computed(() => sections.value.recommendedTracks || []);
const topTracks = computed(() => sections.value.topTracks || []);
const artists = computed(() => sections.value.artists || []);
const albums = computed(() => sections.value.albums || []);
const playlists = computed(() => sections.value.playlists || []);
const videos = computed(() => sections.value.videos || []);

const showSkeleton = computed(() => loading.value && !data.value);
const showError = computed(() => !!error.value && !data.value);

async function load({ refresh = false } = {}) {
  const sequence = ++loadSequence;
  loading.value = true;
  error.value = "";
  try {
    const next = await fetchQuickAccess({ refresh });
    if (sequence !== loadSequence) return;
    data.value = next;
  } catch (err) {
    if (sequence !== loadSequence) return;
    // Con datos previos se conservan; sin datos se ofrece reintentar.
    error.value = err.message || "No se pudo cargar el acceso rápido.";
  } finally {
    if (sequence === loadSequence) loading.value = false;
  }
}

/** Recarga cada sección del modal (recomendadas, destacados y biblioteca). */
async function refreshSections() {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    await Promise.all([load({ refresh: true }), refreshLibrary()]);
  } finally {
    refreshing.value = false;
  }
}

function close() {
  closeMenu();
  emit("update:status", "");
  emit("close");
}

function onOverlayPointerDown(event) {
  pressedOnOverlay = event.target === event.currentTarget;
}

function onOverlayClick(event) {
  const shouldClose = pressedOnOverlay && event.target === event.currentTarget;
  pressedOnOverlay = false;
  if (shouldClose) close();
}

function onKeyDown(event) {
  if (!props.open || event.key !== "Escape" || props.detailOpen) return;
  // Con un menú contextual abierto, ESC solo lo cierra a él.
  if (document.querySelector(".search-context-menu")) return;
  close();
}

function showMore(kind) {
  if (kind === "library") {
    emit("show-more", {
      title: "Tu biblioteca",
      creator: "Canciones descargadas",
      tracks: library.value,
    });
    return;
  }
  const isTop = kind === "top";
  emit("show-more", {
    title: isTop ? "Canciones más escuchadas" : "Canciones recomendadas",
    creator: isTop ? "Tu historial de escucha" : "Elegidas para ti",
    tracks: isTop ? topTracks.value : recommended.value,
  });
}

function openCardMenu(event, item) {
  openMenu(event, item, "Ver detalle");
}

const PLAY_NEXT_ENTRY = { id: "play-next", label: "Reproducir a continuación" };
const DOWNLOAD_ENTRY = { id: "download", label: "Descargar canción" };
const REMOVE_DOWNLOAD_ENTRY = { id: "remove-download", label: "Quitar descarga" };

/** Clic derecho sobre una canción (recomendadas, más escuchadas, biblioteca). */
function openTrackMenu(event, track) {
  if (!track?.videoId) return;
  // Si ya está descargada, la opción pasa a ser quitar la descarga.
  openMenu(event, track, [
    PLAY_NEXT_ENTRY,
    downloadedIds.value.has(track.videoId) ? REMOVE_DOWNLOAD_ENTRY : DOWNLOAD_ENTRY,
  ]);
}

function handleCardMenuAction(item, entryId) {
  if (!item) return;
  if (entryId === PLAY_NEXT_ENTRY.id) {
    emit("track-play-next", { ...item, source: "play_next" });
  } else if (entryId === DOWNLOAD_ENTRY.id) emit("track-download", item);
  else if (entryId === REMOVE_DOWNLOAD_ENTRY.id) emit("track-remove-download", item);
  else if (item.type === "playlist") emit("playlist-detail", item);
  else if (item.type === "artist") emit("artist-detail", item);
  else if (item.type === "album") emit("album-detail", item);
  closeMenu();
}

function playVideo(video) {
  emit("track-selected", { ...video, source: "manual" });
}

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) {
      closeMenu();
      return;
    }
    resetSearch();
    data.value = getCachedQuickAccess();
    void load();
    void refreshLibrary();
    await nextTick();
    searchInput.value?.focus();
  },
  { immediate: true },
);

onMounted(() => document.addEventListener("keydown", onKeyDown));
onUnmounted(() => document.removeEventListener("keydown", onKeyDown));

defineExpose({ setStatus });
</script>

<template>
  <div
    v-if="open"
    class="quick-access-overlay"
    @pointerdown="onOverlayPointerDown"
    @click="onOverlayClick"
  >
    <section
      class="quick-access-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="quick-access-title"
    >
      <header class="qa-header">
        <div class="qa-title-row">
          <div>
            <h2 id="quick-access-title">
              <span class="qa-live-dot" aria-hidden="true"></span>
              Explorar y Reproducir
            </h2>
            <p class="qa-subtitle">
              Elige música para reproducir al instante o busca algo nuevo.
            </p>
          </div>
          <div class="qa-header-actions">
            <button
              class="qa-refresh"
              :class="{ 'is-busy': refreshing }"
              type="button"
              title="Actualizar"
              aria-label="Actualizar secciones"
              :aria-busy="refreshing"
              :disabled="refreshing"
              @click="refreshSections"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path
                  d="M12 6v3l4-4-4-4v3c-4.42 0-8 3.58-8 8 0 1.57.46 3.03 1.24 4.26L6.7 14.8c-.45-.83-.7-1.79-.7-2.8 0-3.31 2.69-6 6-6zm6.76 1.74L17.3 9.2c.44.84.7 1.79.7 2.8 0 3.31-2.69 6-6 6v-3l-4 4 4 4v-3c4.42 0 8-3.58 8-8 0-1.57-.46-3.03-1.24-4.26z"
                ></path>
              </svg>
            </button>
            <button
              class="qa-close"
              type="button"
              aria-label="Cerrar acceso rápido"
              @click="close"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6 6 12 12M18 6 6 18"></path>
              </svg>
            </button>
          </div>
        </div>

        <div class="qa-search">
          <svg class="qa-search-icon" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="10.8" cy="10.8" r="6.2"></circle>
            <path d="m15.4 15.4 4.1 4.1"></path>
          </svg>
          <input
            ref="searchInput"
            v-model="query"
            class="qa-search-input"
            type="text"
            placeholder="Buscar canción, artista, álbum o playlist"
            aria-label="Buscar"
            @input="handleInput"
          >
        </div>
        <div class="qa-filters" role="group" aria-label="Filtrar resultados">
          <button
            v-for="filter in SEARCH_FILTERS"
            :key="filter.id"
            class="qa-filter"
            type="button"
            :aria-pressed="activeFilter === filter.id"
            @click="toggleFilter(filter.id)"
          >
            {{ filter.label }}
          </button>
        </div>
      </header>

      <div class="qa-body">
        <!-- Búsqueda activa: reemplaza el contenido por los resultados. -->
        <template v-if="isSearching">
          <p v-if="displayStatus" class="qa-status" aria-live="polite">
            {{ displayStatus }}
          </p>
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
        </template>

        <template v-else>
          <div v-if="showError" class="qa-error" role="alert">
            <p>{{ error }}</p>
            <button type="button" class="qa-retry" @click="load">Reintentar</button>
          </div>

          <div v-else-if="showSkeleton" class="qa-skeleton-wrap" aria-busy="true">
            <div class="qa-songs">
              <div class="qa-skeleton-list">
                <span v-for="n in 5" :key="`a${n}`" class="qa-skeleton qa-skeleton-row"></span>
              </div>
              <div class="qa-skeleton-list">
                <span v-for="n in 5" :key="`b${n}`" class="qa-skeleton qa-skeleton-row"></span>
              </div>
            </div>
            <div v-for="row in 4" :key="`r${row}`" class="qa-cards">
              <span v-for="n in 5" :key="n" class="qa-skeleton qa-skeleton-card"></span>
            </div>
          </div>

          <template v-else>
            <div class="qa-songs">
              <section class="qa-section" aria-labelledby="qa-rec-title">
                <div class="qa-section-head">
                  <h3 id="qa-rec-title">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"></path>
                    </svg>
                    Canciones recomendadas
                  </h3>
                  <button
                    v-if="recommended.length > PREVIEW_COUNT"
                    class="qa-more"
                    type="button"
                    @click="showMore('recommended')"
                  >
                    Ver más ({{ recommended.length }})
                  </button>
                </div>
                <div class="qa-track-list">
                  <QuickTrackRow
                    v-for="(track, index) in recommended.slice(0, PREVIEW_COUNT)"
                    :key="track.videoId"
                    :track="track"
                    :index="index"
                    @select="emit('track-selected', $event)"
                    @menu="openTrackMenu"
                  />
                  <p v-if="!recommended.length" class="qa-empty">
                    Escucha algo para recibir recomendaciones.
                  </p>
                </div>
              </section>

              <section class="qa-section" aria-labelledby="qa-top-title">
                <div class="qa-section-head">
                  <h3 id="qa-top-title">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M5 20V10M12 20V4M19 20v-7"></path>
                    </svg>
                    Canciones más escuchadas
                  </h3>
                  <button
                    v-if="topTracks.length > PREVIEW_COUNT"
                    class="qa-more"
                    type="button"
                    @click="showMore('top')"
                  >
                    Ver más ({{ topTracks.length }})
                  </button>
                </div>
                <div class="qa-track-list">
                  <QuickTrackRow
                    v-for="(track, index) in topTracks.slice(0, PREVIEW_COUNT)"
                    :key="track.videoId"
                    :track="track"
                    :index="index"
                    @select="emit('track-selected', $event)"
                    @menu="openTrackMenu"
                  />
                  <p v-if="!topTracks.length" class="qa-empty">
                    Aún no hay canciones escuchadas.
                  </p>
                </div>
              </section>
            </div>

            <section v-if="artists.length" class="qa-section" aria-labelledby="qa-artists-title">
              <div class="qa-section-head">
                <h3 id="qa-artists-title">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20c0-3.3 3.6-6 8-6s8 2.7 8 6"></path>
                  </svg>
                  Artistas destacados
                </h3>
              </div>
              <div class="qa-cards">
                <QuickCard
                  v-for="(artist, index) in artists"
                  :key="artist.artistId"
                  :item="artist"
                  :index="index"
                  variant="artist"
                  @select="emit('artist-selected', $event)"
                  @detail="openCardMenu"
                />
              </div>
            </section>

            <section v-if="albums.length" class="qa-section" aria-labelledby="qa-albums-title">
              <div class="qa-section-head">
                <h3 id="qa-albums-title">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="12" r="8"></circle>
                    <circle cx="12" cy="12" r="2"></circle>
                  </svg>
                  Álbumes destacados
                </h3>
              </div>
              <div class="qa-cards">
                <QuickCard
                  v-for="(album, index) in albums"
                  :key="album.albumId"
                  :item="album"
                  :index="index"
                  variant="album"
                  @select="emit('album-selected', $event)"
                  @detail="openCardMenu"
                />
              </div>
            </section>

            <section v-if="playlists.length" class="qa-section" aria-labelledby="qa-playlists-title">
              <div class="qa-section-head">
                <h3 id="qa-playlists-title">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4 7h16M4 12h16M4 17h10"></path>
                  </svg>
                  Playlists destacados
                </h3>
              </div>
              <div class="qa-cards">
                <QuickCard
                  v-for="(playlist, index) in playlists"
                  :key="playlist.playlistId"
                  :item="playlist"
                  :index="index"
                  variant="playlist"
                  @select="emit('playlist-selected', $event)"
                  @detail="openCardMenu"
                />
              </div>
            </section>

            <section v-if="videos.length" class="qa-section" aria-labelledby="qa-videos-title">
              <div class="qa-section-head">
                <h3 id="qa-videos-title">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M3 6h18v12H3zM10 9l5 3-5 3z"></path>
                  </svg>
                  Videos destacados
                </h3>
              </div>
              <div class="qa-cards">
                <QuickCard
                  v-for="(video, index) in videos"
                  :key="video.videoId"
                  :item="video"
                  :index="index"
                  variant="video"
                  @select="playVideo"
                />
              </div>
            </section>
          </template>

          <!-- Última sección: siempre visible, también sin conexión. -->
          <section class="qa-section" aria-labelledby="qa-library-title">
            <div class="qa-section-head">
              <h3 id="qa-library-title">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 4v10m0 0-4-4m4 4 4-4M5 19h14"></path>
                </svg>
                Tu biblioteca
              </h3>
              <button
                v-if="library.length > PREVIEW_COUNT"
                class="qa-more"
                type="button"
                @click="showMore('library')"
              >
                Ver todos ({{ library.length }})
              </button>
            </div>
            <div class="qa-track-list">
              <QuickTrackRow
                v-for="(track, index) in library.slice(0, PREVIEW_COUNT)"
                :key="track.videoId"
                :track="track"
                :index="index"
                @select="emit('track-selected', $event)"
                @menu="openTrackMenu"
              />
              <p v-if="!library.length" class="qa-empty">
                Aún no descargaste canciones. Haz clic derecho sobre una canción
                y elige «Descargar canción».
              </p>
            </div>
          </section>
        </template>
      </div>

      <footer class="qa-footer">
        <span>Presiona <kbd>ESC</kbd> para cerrar</span>
      </footer>
    </section>
  </div>

  <ItemContextMenu :menu="menu" @select="handleCardMenuAction" />
</template>
