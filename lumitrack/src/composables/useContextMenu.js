import { onMounted, onUnmounted, ref } from "vue";

function positionMenu(event, width, height) {
  const left =
    event.clientX + width <= window.innerWidth
      ? event.clientX
      : event.clientX - width;
  const top = Math.min(
    Math.max(0, event.clientY),
    Math.max(0, window.innerHeight - height),
  );
  return {
    left: `${Math.min(Math.max(0, left), Math.max(0, window.innerWidth - width))}px`,
    top: `${top}px`,
  };
}

/** Alto aproximado de una opción del menú (padding + línea) y del contenedor. */
const ENTRY_HEIGHT = 38;
const MENU_PADDING = 10;

/**
 * Menú contextual (clic derecho). Se cierra al hacer clic afuera, scrollear,
 * redimensionar o con ESC (ESC no se propaga a otros listeners: cierra solo el
 * menú, no el modal que lo contiene).
 */
export function useContextMenu({ width = 200 } = {}) {
  const menu = ref(null);

  function close() {
    menu.value = null;
  }

  /**
   * @param {MouseEvent} event
   * @param {object} item elemento sobre el que se abrió el menú
   * @param {string | Array<{ id: string, label: string }>} entries una opción
   *   (texto) o varias, en el orden en que se muestran
   */
  function open(event, item, entries) {
    event.preventDefault();
    const options =
      typeof entries === "string" ? [{ id: "default", label: entries }] : entries;
    const height = MENU_PADDING + ENTRY_HEIGHT * options.length;
    menu.value = {
      item,
      label: options[0]?.label || "",
      entries: options,
      style: positionMenu(event, width, height),
    };
  }

  function onPointerDown(event) {
    if (!menu.value) return;
    const el = document.querySelector(".search-context-menu");
    if (el && !el.contains(event.target)) close();
  }

  function onKeyDown(event) {
    if (event.key === "Escape" && menu.value) {
      close();
      event.stopImmediatePropagation();
    }
  }

  onMounted(() => {
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
  });

  onUnmounted(() => {
    document.removeEventListener("pointerdown", onPointerDown);
    document.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("scroll", close, true);
    window.removeEventListener("resize", close);
  });

  return { menu, open, close };
}
