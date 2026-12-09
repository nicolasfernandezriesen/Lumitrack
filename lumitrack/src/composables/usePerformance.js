import { computed, ref } from "vue";
import {
  applyPerfProfile,
  fetchPresets,
  fetchSettings,
  saveSetting,
} from "../services/settingsApi.js";

/** Defaults = preset alto (hasta que llegue loadSettings). */
const DEFAULTS = {
  perfProfile: "alto",
  perfProfileSource: "default",
  fpsCap: 30,
  barCount: 100,
  fftSize: 4096,
  analyserSmoothing: 0.75,
  visualFx: "full",
  barGlow: "full",
  backdropBlur: true,
  queueHistory: 15,
  queueUpcoming: 30,
};

const settings = ref({ ...DEFAULTS });
const presets = ref(null);
const applying = ref(false);

function applyDocumentFx(s) {
  const root = document.documentElement;
  root.dataset.fx = s.visualFx || "full";
  root.dataset.glow = s.barGlow || "full";
  root.dataset.blur = s.backdropBlur === false ? "off" : "on";
}

if (typeof document !== "undefined") applyDocumentFx(DEFAULTS);

/** @type {{ applyConfig?: Function } | null} */
let audioEngine = null;
/** @type {{ setLimits?: Function } | null} */
let playlist = null;

function applyLocal(next) {
  settings.value = { ...DEFAULTS, ...next };
  applyDocumentFx(settings.value);

  // Primero el motor; el Visualizer reacciona después vía barCount.
  audioEngine?.applyConfig?.({
    fpsCap: settings.value.fpsCap,
    barCount: settings.value.barCount,
    fftSize: settings.value.fftSize,
    analyserSmoothing: settings.value.analyserSmoothing,
  });
  playlist?.setLimits?.({
    history: settings.value.queueHistory,
    upcoming: settings.value.queueUpcoming,
  });
}

/**
 * Singleton de rendimiento (como useUiShell).
 * La carga de settings la dispara App.vue vía applyFromSettings.
 */
export function usePerformance() {
  const barCount = computed(() => settings.value.barCount);
  const fpsCap = computed(() => settings.value.fpsCap);
  const visualFx = computed(() => settings.value.visualFx);
  const barGlow = computed(() => settings.value.barGlow);
  const backdropBlur = computed(() => settings.value.backdropBlur);
  const perfProfile = computed(() => settings.value.perfProfile);
  const perfProfileSource = computed(() => settings.value.perfProfileSource);
  const isCustomProfile = computed(() => settings.value.perfProfile === "personalizado");
  const isAutoRecommended = computed(
    () => settings.value.perfProfileSource === "auto",
  );

  function bindAudioEngine(engine) {
    audioEngine = engine;
    if (engine) {
      engine.applyConfig({
        fpsCap: settings.value.fpsCap,
        barCount: settings.value.barCount,
        fftSize: settings.value.fftSize,
        analyserSmoothing: settings.value.analyserSmoothing,
      });
    }
  }

  function bindPlaylist(controller) {
    playlist = controller;
    controller?.setLimits?.({
      history: settings.value.queueHistory,
      upcoming: settings.value.queueUpcoming,
    });
  }

  /** Reutiliza el objeto ya leído por loadSettings() en App.vue. */
  async function applyFromSettings(fetched) {
    if (!presets.value) {
      try {
        presets.value = await fetchPresets();
      } catch (err) {
        console.error(err);
      }
    }
    applyLocal(fetched || {});
  }

  async function setProfile(name) {
    applying.value = true;
    try {
      const next = await applyPerfProfile(name);
      applyLocal(next);
      return next;
    } finally {
      applying.value = false;
    }
  }

  /**
   * Cambia un ajuste suelto: se ve al instante, se guarda en la DB y luego
   * se reconcilia con el servidor (que pasa el perfil a "personalizado").
   */
  async function setSetting(key, value) {
    const previous = { ...settings.value };
    if (previous[key] === value) return;

    applyLocal({
      ...previous,
      [key]: value,
      perfProfile: "personalizado",
      perfProfileSource: "user",
    });
    try {
      await saveSetting(key, value);
      applyLocal({ ...settings.value, ...(await fetchSettings()) });
    } catch (err) {
      applyLocal(previous);
      throw err;
    }
  }

  return {
    settings,
    presets,
    applying,
    barCount,
    fpsCap,
    visualFx,
    barGlow,
    backdropBlur,
    perfProfile,
    perfProfileSource,
    isCustomProfile,
    isAutoRecommended,
    bindAudioEngine,
    bindPlaylist,
    applyFromSettings,
    setProfile,
    setSetting,
  };
}
