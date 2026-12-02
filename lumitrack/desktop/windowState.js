// Persistencia de la ventana principal (posición, tamaño, modo y monitor).
// Costo: 1 upsert de una fila de enteros, con debounce y siempre al cerrar.
import { screen } from "electron";

const DEFAULT_SIZE = { width: 1280, height: 800 };
const MIN_SIZE = { width: 960, height: 640 };
const SAVE_DEBOUNCE_MS = 800;
const MIN_VISIBLE_PX = 120;

async function repo() {
  return import("../server/db/repositories/stateWindowRepository.js");
}

function sameBounds(a, b) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * Consulta a Windows (vía screen) qué monitores están conectados ahora y
 * decide dónde abrir. Nunca lanza: ante cualquier error devuelve el default.
 * @returns {Promise<{
 *   bounds: {x?: number, y?: number, width: number, height: number},
 *   mode: "normal"|"maximized"|"fullscreen",
 *   display: Electron.Display,
 *   reason: string,
 * }>}
 */
export async function resolveWindowPlacement() {
  const primary = screen.getPrimaryDisplay();
  const fallback = {
    bounds: { ...DEFAULT_SIZE },
    mode: "normal",
    display: primary,
    reason: "sin estado guardado",
  };

  let saved;
  try {
    saved = (await repo()).get();
  } catch (err) {
    console.error("[window] No se pudo leer state_window:", err);
    return fallback;
  }
  if (!saved) return fallback;

  const displays = screen.getAllDisplays();
  const savedArea = {
    x: saved.display_x,
    y: saved.display_y,
    width: saved.display_w,
    height: saved.display_h,
  };

  // 1) mismo id de monitor; 2) mismo rectángulo (los ids pueden cambiar al reconectar).
  let display =
    displays.find((d) => d.id === saved.display_id) ??
    displays.find((d) => sameBounds(d.bounds, savedArea));
  const mode = saved.mode === "minimized" ? "normal" : saved.mode;

  if (!display) {
    // Monitor desconectado: abrir en el principal, centrado y con el modo guardado.
    return {
      bounds: { ...DEFAULT_SIZE },
      mode,
      display: primary,
      reason: `monitor ${saved.display_id} no está conectado; se usa el principal`,
    };
  }

  const area = display.workArea;
  const width = Math.min(Math.max(saved.width, MIN_SIZE.width), area.width);
  const height = Math.min(Math.max(saved.height, MIN_SIZE.height), area.height);
  let { x, y } = saved;

  // Si cambió resolución/escala/disposición, la posición puede quedar fuera: se corrige.
  const visibleW = Math.min(x + width, area.x + area.width) - Math.max(x, area.x);
  const visibleH = Math.min(y + height, area.y + area.height) - Math.max(y, area.y);
  if (visibleW < MIN_VISIBLE_PX || visibleH < MIN_VISIBLE_PX) {
    x = area.x + Math.round((area.width - width) / 2);
    y = area.y + Math.round((area.height - height) / 2);
  }

  return {
    bounds: { x, y, width, height },
    mode,
    display,
    reason: `monitor ${display.id} conectado`,
  };
}

/** Centra una ventana pequeña (splash) en el monitor elegido. */
export function centeredOn(display, width, height) {
  const a = display.workArea;
  return {
    x: a.x + Math.round((a.width - width) / 2),
    y: a.y + Math.round((a.height - height) / 2),
  };
}

/** Aplica maximizado/pantalla completa (antes de show) según lo guardado. */
export function applyMode(win, mode) {
  if (mode === "fullscreen") win.setFullScreen(true);
  else if (mode === "maximized") win.maximize();
}

/** Escucha cambios y persiste el estado. Devuelve una función para guardar ya. */
export function trackWindowState(win, initialMode = "normal") {
  let lastMode = initialMode; // último modo no minimizado
  let timer = null;

  const snapshot = () => {
    if (win.isDestroyed()) return null;
    if (!win.isMinimized()) {
      lastMode = win.isFullScreen() ? "fullscreen" : win.isMaximized() ? "maximized" : "normal";
    }
    // Geometría restaurada: sirve para volver de maximizado/fullscreen al tamaño previo.
    const b = win.getNormalBounds();
    const d = screen.getDisplayMatching(win.getBounds());
    return {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      mode: lastMode,
      displayId: d.id,
      displayX: d.bounds.x,
      displayY: d.bounds.y,
      displayW: d.bounds.width,
      displayH: d.bounds.height,
      scaleFactor: d.scaleFactor,
    };
  };

  const saveNow = async () => {
    clearTimeout(timer);
    timer = null;
    try {
      const s = snapshot();
      if (s) (await repo()).save(s);
    } catch (err) {
      console.error("[window] No se pudo guardar state_window:", err);
    }
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(saveNow, SAVE_DEBOUNCE_MS);
  };

  for (const evt of [
    "move",
    "resize",
    "maximize",
    "unmaximize",
    "minimize",
    "restore",
    "enter-full-screen",
    "leave-full-screen",
  ]) {
    win.on(evt, schedule);
  }
  win.on("close", saveNow);
  return saveNow;
}

export { DEFAULT_SIZE, MIN_SIZE };
