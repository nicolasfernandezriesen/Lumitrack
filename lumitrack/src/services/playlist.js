import { fetchRelatedTracks, syncPlaylistWindow } from "./searchApi.js";

const WINDOW_SYNC_DEBOUNCE_MS = 180;

function trackIdentity(track) {
  return track?.playlistEntryId || track?.videoId;
}

function isSameTrack(left, right) {
  return trackIdentity(left) === trackIdentity(right);
}

function withSource(track, source) {
  if (!track?.videoId) return track;
  return {
    ...track,
    source: track.source || source,
  };
}

/**
 * Estado de playlist en el cliente: historial + cola de similares.
 * Fase B: anti-repetición por sesión (se reinicia al refrescar la playlist)
 * + ranking local en /api/related.
 */
export function createPlaylistController() {
  let current = null;
  /** @type {object[]} */
  let history = [];
  /** @type {object[]} */
  let upcoming = [];
  let maxHistory = 15;
  let maxUpcoming = 30;
  const playlistTrackIds = new Set();
  const playlistUpcomingCounts = new Map();
  const removedUpcomingIds = new Set();
  /** videoIds escuchados/vistos en la sesión actual de playlist. */
  const sessionPlayedIds = new Set();
  let refillToken = 0;
  let syncTimer = null;
  let syncToken = 0;
  /** Si true, no rellena con radio/relacionados (p. ej. playlist de artista). */
  let suppressRelatedRefill = false;
  /** @type {((snapshot: object) => void) | null} */
  let onChange = null;

  function rememberPlayed(track) {
    if (track?.videoId) sessionPlayedIds.add(track.videoId);
  }

  function resetSessionPenalty() {
    sessionPlayedIds.clear();
  }

  /** Recorta historial/cola al bajar los límites y emite snapshot. */
  function setLimits({ history: historyLimit, upcoming: upcomingLimit } = {}) {
    if (Number.isFinite(historyLimit)) maxHistory = Math.max(0, historyLimit);
    if (Number.isFinite(upcomingLimit)) maxUpcoming = Math.max(1, upcomingLimit);
    const historyTrimmed = history.length > maxHistory;
    const upcomingTrimmed = upcoming.length > maxUpcoming;
    if (historyTrimmed) history = history.slice(0, maxHistory);
    if (upcomingTrimmed) {
      upcoming = upcoming.slice(0, maxUpcoming);
      refreshPlaylistUpcoming();
    }
    if (historyTrimmed || upcomingTrimmed) emit();
  }

  function snapshot() {
    return {
      current,
      previous: history[0] || null,
      next: upcoming[0] || null,
      history: history.slice(),
      upcoming: upcoming.slice(),
      hasPrevious: history.length > 0,
      hasNext: upcoming.length > 0,
    };
  }

  function refreshPlaylistUpcoming() {
    playlistUpcomingCounts.clear();
    for (const track of upcoming) {
      if (!playlistTrackIds.has(track.videoId)) continue;
      playlistUpcomingCounts.set(
        track.videoId,
        (playlistUpcomingCounts.get(track.videoId) || 0) + 1,
      );
    }
  }

  /** @param {{ urgent?: boolean }} [opts] urgent = cambio de pista (prefetch inmediato). */
  function emit({ urgent = false } = {}) {
    onChange?.(snapshot());
    if (urgent) {
      if (syncTimer) {
        clearTimeout(syncTimer);
        syncTimer = null;
      }
      void pushWindow();
      return;
    }
    schedulePushWindow();
  }

  function schedulePushWindow() {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = null;
      void pushWindow();
    }, WINDOW_SYNC_DEBOUNCE_MS);
  }

  async function pushWindow() {
    if (!current) return;
    const token = ++syncToken;
    // Historial y próximas completas dentro de los límites locales;
    // el servidor recorta según sus propios ajustes.
    const payload = {
      current: current.videoId,
      history: history.map((t) => t.videoId),
      upcoming: upcoming.map((t) => t.videoId),
    };
    try {
      await syncPlaylistWindow(payload);
    } catch (err) {
      if (token !== syncToken) return;
      console.warn("No se pudo sincronizar la ventana de playlist:", err);
    }
  }

  function excludeIds() {
    const ids = new Set();
    if (current?.videoId) ids.add(current.videoId);
    for (const t of history) {
      if (t?.videoId) ids.add(t.videoId);
    }
    for (const t of upcoming) {
      if (t?.videoId) ids.add(t.videoId);
    }
    for (const id of removedUpcomingIds) ids.add(id);
    for (const id of sessionPlayedIds) ids.add(id);
    return [...ids];
  }

  async function refillUpcoming(seedTrack) {
    if (suppressRelatedRefill) return;
    if (playlistUpcomingCounts.size) return;
    const token = ++refillToken;
    const seed = seedTrack || current;
    if (!seed?.videoId) return;

    try {
      const related = await fetchRelatedTracks(seed.videoId, excludeIds(), {
        artist: seed.artist,
        artistId: seed.artistId,
        genre: seed.genre,
      });
      if (token !== refillToken) return;

      const seen = new Set(excludeIds());
      const additions = [];
      for (const track of related) {
        if (!track?.videoId || seen.has(track.videoId)) continue;
        seen.add(track.videoId);
        additions.push(withSource(track, track.source || "recommender"));
        if (upcoming.length + additions.length >= maxUpcoming) break;
      }

      if (additions.length) {
        upcoming = [...upcoming, ...additions].slice(0, maxUpcoming);
        refreshPlaylistUpcoming();
        emit();
      }
    } catch (err) {
      console.warn("No se pudieron cargar canciones relacionadas:", err);
    }
  }

  /** Arranca (o reinicia) la playlist al elegir una canción desde la búsqueda. */
  async function playFromSelection(track) {
    if (!track?.videoId) return snapshot();
    const selected = withSource(track, track.source || "manual");
    suppressRelatedRefill = false;

    const historyIndex = history.findIndex(
      (queued) => isSameTrack(queued, selected),
    );
    const upcomingIndex = upcoming.findIndex(
      (queued) => isSameTrack(queued, selected),
    );
    if (historyIndex >= 0 || upcomingIndex >= 0) {
      removedUpcomingIds.delete(selected.videoId);
    } else {
      // Nueva sesión de escucha → reinicia anti-repetición.
      removedUpcomingIds.clear();
      resetSessionPenalty();
    }

    if (historyIndex >= 0) {
      const newerHistory = history.slice(0, historyIndex).reverse();
      history = history.slice(historyIndex + 1);
      const queuedIds = new Set(newerHistory.map(trackIdentity));
      upcoming = [
        ...newerHistory,
        ...upcoming.filter((queued) => !queuedIds.has(trackIdentity(queued))),
      ];
      current = selected;
      rememberPlayed(selected);
      refreshPlaylistUpcoming();
      refillToken += 1;
      emit({ urgent: true });
      await refillUpcoming(selected);
      return snapshot();
    }

    const remainingUpcoming =
      upcomingIndex >= 0
        ? upcoming.filter((queued) => !isSameTrack(queued, selected))
        : [];

    if (
      historyIndex < 0 &&
      upcomingIndex < 0 &&
      !playlistTrackIds.has(selected.videoId)
    ) {
      playlistTrackIds.clear();
    }
    if (current && current.videoId !== selected.videoId) {
      rememberPlayed(current);
      history = [
        current,
        ...history.filter((t) => !isSameTrack(t, current)),
      ].slice(0, maxHistory);
    }

    upcoming = remainingUpcoming;
    history = history.filter((queued) => !isSameTrack(queued, selected));
    current = selected;
    rememberPlayed(selected);
    refreshPlaylistUpcoming();
    emit({ urgent: true });
    await refillUpcoming(selected);
    return snapshot();
  }

  /**
   * Reproduce una playlist completa desde la pista seleccionada.
   * @param {object[]} tracks
   * @param {number} startIndex
   * @param {{ suppressRelatedRefill?: boolean }} [options]
   */
  async function playPlaylist(tracks, startIndex = 0, options = {}) {
    if (!Array.isArray(tracks) || !Number.isInteger(startIndex)) {
      return snapshot();
    }
    if (!tracks[startIndex]?.videoId) return snapshot();
    const playlistTracks = tracks
      .slice(startIndex)
      .map((track, index) => {
        if (!track?.videoId) return null;
        return withSource(
          {
            ...track,
            playlistEntryId:
              track.playlistEntryId ||
              `${startIndex + index}:${track.videoId}`,
          },
          track.source || "playlist",
        );
      })
      .filter(Boolean);
    const selected = playlistTracks[0];
    if (!selected) return snapshot();

    suppressRelatedRefill = Boolean(options.suppressRelatedRefill);
    playlistTrackIds.clear();
    resetSessionPenalty();
    for (const track of playlistTracks) {
      if (track?.videoId) {
        playlistTrackIds.add(track.videoId);
        sessionPlayedIds.add(track.videoId);
      }
    }
    current = selected;
    history = [];
    upcoming = playlistTracks.slice(1);
    removedUpcomingIds.clear();
    refreshPlaylistUpcoming();
    refillToken += 1;
    emit({ urgent: true });
    return snapshot();
  }

  /** Coloca la pista elegida al principio de lo que queda por reproducir. */
  function playNext(track) {
    if (!track?.videoId) return snapshot();
    if (!current) return playFromSelection(track);
    if (current.videoId === track.videoId) return snapshot();

    const queued = withSource(track, "play_next");
    removedUpcomingIds.delete(queued.videoId);
    refillToken += 1;
    upcoming = [
      queued,
      ...upcoming.filter((item) => !isSameTrack(item, queued)),
    ];
    refreshPlaylistUpcoming();
    emit({ urgent: true });
    if (upcoming.length < maxUpcoming) void refillUpcoming(current);
    return snapshot();
  }

  function reorderUpcoming(fromIndex, toIndex) {
    if (
      !Number.isInteger(fromIndex) ||
      !Number.isInteger(toIndex) ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= upcoming.length ||
      toIndex >= upcoming.length ||
      fromIndex === toIndex
    ) {
      return snapshot();
    }

    const reordered = upcoming.slice();
    const [track] = reordered.splice(fromIndex, 1);
    reordered.splice(toIndex, 0, track);
    upcoming = reordered;
    refreshPlaylistUpcoming();
    emit();
    return snapshot();
  }

  /**
   * Quita una pista de historial/cola.
   * @returns {{ snapshot: object, removedTrack: object | null, removedFromUpcoming: boolean }}
   */
  function removeTrack(videoId) {
    if (!videoId) {
      return { snapshot: snapshot(), removedTrack: null, removedFromUpcoming: false };
    }
    const removedTrack =
      upcoming.find((track) => track.videoId === videoId) ||
      history.find((track) => track.videoId === videoId) ||
      null;
    const remainingUpcoming = upcoming.filter(
      (track) => track.videoId !== videoId,
    );
    const remainingHistory = history.filter(
      (track) => track.videoId !== videoId,
    );
    if (
      remainingUpcoming.length === upcoming.length &&
      remainingHistory.length === history.length
    ) {
      return { snapshot: snapshot(), removedTrack: null, removedFromUpcoming: false };
    }
    const removedFromUpcoming = remainingUpcoming.length !== upcoming.length;
    if (removedFromUpcoming) {
      removedUpcomingIds.delete(videoId);
      removedUpcomingIds.add(videoId);
      if (removedUpcomingIds.size > maxUpcoming) {
        removedUpcomingIds.delete(removedUpcomingIds.values().next().value);
      }
      refillToken += 1;
    }
    upcoming = remainingUpcoming;
    history = remainingHistory;
    refreshPlaylistUpcoming();
    emit();
    if (removedFromUpcoming && current) void refillUpcoming(current);
    return {
      snapshot: snapshot(),
      removedTrack,
      removedFromUpcoming,
    };
  }

  function peekNext() {
    return upcoming[0] || null;
  }

  function peekPrevious() {
    return history[0] || null;
  }

  /** Avanza a la siguiente; rellena la cola si hace falta. */
  async function goNext() {
    if (!current) return null;
    rememberPlayed(current);
    const next = upcoming.shift() || null;
    if (!next) {
      await refillUpcoming(current);
      const retry = upcoming.shift() || null;
      if (!retry) return null;
      history = [
        current,
        ...history.filter((t) => !isSameTrack(t, current)),
      ].slice(0, maxHistory);
      current = retry;
      rememberPlayed(current);
      emit({ urgent: true });
      void refillUpcoming(current);
      return current;
    }

    refreshPlaylistUpcoming();
    history = [
      current,
      ...history.filter((t) => !isSameTrack(t, current)),
    ].slice(0, maxHistory);
    current = next;
    rememberPlayed(current);
    emit({ urgent: true });
    void refillUpcoming(current);
    return current;
  }

  /** Retrocede a la canción anterior de la playlist, si hay. */
  function goPrevious() {
    if (!history.length || !current) return null;
    refillToken += 1;
    rememberPlayed(current);
    const prev = history.shift();
    upcoming = [
      current,
      ...upcoming.filter((t) => !isSameTrack(t, current)),
    ];
    current = prev;
    rememberPlayed(current);
    refreshPlaylistUpcoming();
    emit({ urgent: true });
    if (upcoming.length < maxUpcoming) void refillUpcoming(current);
    return current;
  }

  function subscribe(callback) {
    onChange = callback;
    callback(snapshot());
  }

  return {
    playFromSelection,
    playPlaylist,
    playNext,
    reorderUpcoming,
    removeTrack,
    goNext,
    goPrevious,
    peekNext,
    peekPrevious,
    snapshot,
    subscribe,
    setLimits,
  };
}
