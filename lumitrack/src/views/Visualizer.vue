<script setup>
import { onMounted, watch, ref } from "vue";
import "../styles/views/visualizer.css";

const props = defineProps({
  barCount: { type: Number, required: true },
});

const barsWrapEl = ref(null);
/** @type {HTMLElement[]} */
let bars = [];

function buildBars() {
  const wrap = barsWrapEl.value;
  if (!wrap) return;
  wrap.replaceChildren();
  bars = [];
  for (let i = 0; i < props.barCount; i++) {
    const bar = document.createElement("div");
    bar.className = "bar";
    wrap.appendChild(bar);
    bars.push(bar);
  }
}

onMounted(buildBars);
watch(() => props.barCount, buildBars);

function setLevels(levels) {
  const n = Math.min(bars.length, levels.length);
  for (let i = 0; i < n; i++) {
    bars[i].style.height = levels[i] + "%";
  }
}

function applyPalette(dominant, accent2) {
  document.documentElement.style.setProperty(
    "--glow",
    `${dominant.r}, ${dominant.g}, ${dominant.b}`,
  );
  document.documentElement.style.setProperty(
    "--accent",
    `rgb(${dominant.r}, ${dominant.g}, ${dominant.b})`,
  );
  document.documentElement.style.setProperty(
    "--accent-2",
    `rgb(${accent2.r}, ${accent2.g}, ${accent2.b})`,
  );
}

defineExpose({ setLevels, applyPalette });
</script>

<template>
  <div id="bars-wrap" ref="barsWrapEl"></div>
</template>
