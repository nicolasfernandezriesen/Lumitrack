<script setup>
import { onMounted, onUnmounted, watch, ref } from "vue";
import "../styles/views/visualizer.css";

const props = defineProps({
  barCount: { type: Number, required: true },
});

const barsWrapEl = ref(null);
const canvasEl = ref(null);

let ctx = null;
let resizeObserver = null;
/** Redibuja al cambiar el modo de brillo / efectos aunque no haya música sonando. */
let fxObserver = null;
let cssWidth = 0;
let cssHeight = 0;
let dpr = 1;

// Estado de paleta en caché para no leer getComputedStyle por frame.
let palette = {
  glowR: 88,
  glowG: 108,
  glowB: 255,
  accent: "#7c8cff",
  accent2: "#ff6b6b",
};
/** @type {HTMLCanvasElement | null} */
let gradSprite = null;

/** @type {Float32Array} */
let targetLevels = new Float32Array(props.barCount);
/** @type {Float32Array} */
let renderedLevels = new Float32Array(props.barCount);
let lastDrawAt = 0;
/** rAF propio para animar la caída a 0 cuando el motor deja de mandar frames (pausa/fin). */
let settleRafId = null;
const SETTLE_EPSILON = 0.05;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function currentFx() {
  return document.documentElement.dataset.fx || "full";
}

/** "full" = sombra difusa por barra · "low" = halo sin desenfoque. */
function currentGlow() {
  return document.documentElement.dataset.glow || "full";
}

const LOW_GLOW_LAYERS = [
  { grow: 5, alpha: 0.05 },
  { grow: 2.5, alpha: 0.09 },
];

/** Pre-renderiza un gradiente vertical 1×256 para escalar por barra sin recrear CanvasGradient por frame. */
function rebuildGradSprite() {
  if (!gradSprite) {
    gradSprite = document.createElement("canvas");
    gradSprite.width = 1;
    gradSprite.height = 256;
  }
  const gctx = gradSprite.getContext("2d");
  if (!gctx) return;
  const g = gctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, palette.accent2);
  g.addColorStop(0.55, palette.accent);
  g.addColorStop(
    1,
    `rgba(${palette.glowR}, ${palette.glowG}, ${palette.glowB}, 0.25)`,
  );
  gctx.clearRect(0, 0, 1, 256);
  gctx.fillStyle = g;
  gctx.fillRect(0, 0, 1, 256);
}

function resizeCanvas() {
  const wrap = barsWrapEl.value;
  const canvas = canvasEl.value;
  if (!wrap || !canvas) return;

  const rect = wrap.getBoundingClientRect();
  const nextW = Math.max(0, Math.round(rect.width));
  const nextH = Math.max(0, Math.round(rect.height));
  const nextDpr = Math.min(window.devicePixelRatio || 1, 2);

  if (nextW === cssWidth && nextH === cssHeight && nextDpr === dpr) return;

  cssWidth = nextW;
  cssHeight = nextH;
  dpr = nextDpr;
  canvas.width = Math.max(1, Math.round(cssWidth * dpr));
  canvas.height = Math.max(1, Math.round(cssHeight * dpr));

  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawBars(renderedLevels);
  }
}

function resetBuffers(count) {
  const n = Math.max(1, Number(count) || 1);
  stopSettle();
  targetLevels = new Float32Array(n);
  renderedLevels = new Float32Array(n);
  drawBars(renderedLevels);
}

function drawBars(levels) {
  if (!ctx || cssWidth <= 0 || cssHeight <= 0) return;

  const n = Math.min(props.barCount, levels.length);
  if (n <= 0) return;

  if (!gradSprite) rebuildGradSprite();

  ctx.clearRect(0, 0, cssWidth, cssHeight);

  // Replica exacta de: padding: 0 clamp(8px, 1.2vw, 18px); gap: clamp(1px, 0.25vw, 4px)
  const vw = window.innerWidth || cssWidth;
  const padX = clamp(vw * 0.012, 8, 18);
  const gap = clamp(vw * 0.0025, 1, 4);
  const usableW = Math.max(0, cssWidth - padX * 2);
  const barW = Math.max(1, (usableW - gap * (n - 1)) / n);

  // El brillo depende solo del ajuste "Brillo de las barras", no del perfil de efectos.
  const glow = currentGlow();
  if (glow === "full") {
    // Sombra difusa por barra: 1 desenfoque por barra y frame (caro en GPU).
    ctx.shadowColor = `rgba(${palette.glowR}, ${palette.glowG}, ${palette.glowB}, 0.35)`;
    ctx.shadowBlur = 14;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  } else {
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
  }

  if (glow === "low") {
    // Halo barato: rectángulos translúcidos concéntricos, sin ningún desenfoque.
    for (let l = 0; l < LOW_GLOW_LAYERS.length; l++) {
      const { grow, alpha } = LOW_GLOW_LAYERS[l];
      ctx.fillStyle = `rgba(${palette.glowR}, ${palette.glowG}, ${palette.glowB}, ${alpha})`;
      for (let i = 0; i < n; i++) {
        const h = levels[i] * 0.01 * cssHeight;
        if (h < 0.5) continue;
        ctx.fillRect(
          padX + i * (barW + gap) - grow,
          cssHeight - h - grow,
          barW + grow * 2,
          h + grow,
        );
      }
    }
  }

  for (let i = 0; i < n; i++) {
    const h = levels[i] * 0.01 * cssHeight;
    if (h < 0.5) continue;
    const x = padX + i * (barW + gap);
    const y = cssHeight - h;
    ctx.drawImage(gradSprite, 0, 0, 1, 256, x, y, barW, h);
  }
}

function stopSettle() {
  if (settleRafId) cancelAnimationFrame(settleRafId);
  settleRafId = null;
}

/** Avanza renderedLevels hacia targetLevels y dibuja. Devuelve true si ya convergió. */
function stepTowardTargets(now) {
  const dt = lastDrawAt > 0 ? Math.min(100, now - lastDrawAt) : 33;
  lastDrawAt = now;

  // En modo full suaviza como `transition: height 70ms linear`; en reduced/minimal es directo.
  const smooth = currentFx() === "full";
  const alpha = smooth ? 1 - Math.exp(-dt / 35) : 1;
  const n = Math.min(renderedLevels.length, targetLevels.length);
  let settled = true;

  for (let i = 0; i < n; i++) {
    const target = targetLevels[i];
    const next = renderedLevels[i] + (target - renderedLevels[i]) * alpha;
    if (Math.abs(target - next) < SETTLE_EPSILON) {
      renderedLevels[i] = target;
    } else {
      renderedLevels[i] = next;
      settled = false;
    }
  }

  drawBars(renderedLevels);
  return settled;
}

/**
 * @param {ArrayLike<number>} levels
 * @param {{ settle?: boolean }} [opts] settle: último frame del motor (pausa/fin);
 *   el visualizador sigue animando por su cuenta hasta llegar a `levels`.
 */
function setLevels(levels, opts) {
  stopSettle();
  if (renderedLevels.length !== props.barCount) {
    resetBuffers(props.barCount);
  }

  const n = Math.min(props.barCount, levels.length);
  for (let i = 0; i < n; i++) targetLevels[i] = levels[i];

  const settled = stepTowardTargets(performance.now());
  if (!opts?.settle || settled) return;

  const tick = (now) => {
    settleRafId = stepTowardTargets(now) ? null : requestAnimationFrame(tick);
  };
  settleRafId = requestAnimationFrame(tick);
}

function applyPalette(dominant, accent2) {
  palette = {
    glowR: dominant.r,
    glowG: dominant.g,
    glowB: dominant.b,
    accent: `rgb(${dominant.r}, ${dominant.g}, ${dominant.b})`,
    accent2: `rgb(${accent2.r}, ${accent2.g}, ${accent2.b})`,
  };

  const rootStyle = document.documentElement.style;
  rootStyle.setProperty(
    "--glow",
    `${dominant.r}, ${dominant.g}, ${dominant.b}`,
  );
  rootStyle.setProperty("--accent", palette.accent);
  rootStyle.setProperty("--accent-2", palette.accent2);

  rebuildGradSprite();
  drawBars(renderedLevels);
}

onMounted(() => {
  const canvas = canvasEl.value;
  if (!canvas) return;
  ctx = canvas.getContext("2d", { alpha: true });
  resizeCanvas();

  if (typeof ResizeObserver !== "undefined" && barsWrapEl.value) {
    resizeObserver = new ResizeObserver(resizeCanvas);
    resizeObserver.observe(barsWrapEl.value);
  }
  window.addEventListener("resize", resizeCanvas, { passive: true });

  fxObserver = new MutationObserver(() => drawBars(renderedLevels));
  fxObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-glow", "data-fx"],
  });
});

onUnmounted(() => {
  stopSettle();
  fxObserver?.disconnect();
  fxObserver = null;
  resizeObserver?.disconnect();
  resizeObserver = null;
  window.removeEventListener("resize", resizeCanvas);
  ctx = null;
});

watch(() => props.barCount, resetBuffers);

defineExpose({ setLevels, applyPalette });
</script>

<template>
  <div id="bars-wrap" ref="barsWrapEl">
    <canvas ref="canvasEl" class="visualizer-canvas" aria-hidden="true"></canvas>
  </div>
</template>
