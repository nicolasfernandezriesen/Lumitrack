<script setup>
import "../styles/views/panel-actions.css";

defineProps({
  quickAccessOpen: { type: Boolean, default: false },
  searchOpen: { type: Boolean, default: false },
  settingsOpen: { type: Boolean, default: false },
});

const emit = defineEmits(["toggle-quick-access", "toggle-search", "toggle-settings"]);
</script>

<template>
  <div id="panel-actions">
    <button
      id="toggle-quick-access"
      class="panel-action"
      type="button"
      title="Acceso rápido"
      aria-label="Acceso rápido"
      aria-haspopup="dialog"
      :aria-expanded="quickAccessOpen"
      @click="emit('toggle-quick-access')"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 11.2 12 4l8 7.2"></path>
        <path d="M6 10v9.2c0 .44.36.8.8.8H10v-5.2c0-.44.36-.8.8-.8h2.4c.44 0 .8.36.8.8V20h3.2c.44 0 .8-.36.8-.8V10"></path>
      </svg>
    </button>
    <button
      id="toggle-search"
      class="panel-action"
      type="button"
      title="Buscar"
      aria-label="Buscar"
      aria-controls="panel"
      :aria-expanded="searchOpen"
      @click="emit('toggle-search')"
    >
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="10.8" cy="10.8" r="6.2"></circle>
        <path d="m15.4 15.4 4.1 4.1"></path>
      </svg>
    </button>
    <button
      id="toggle-settings"
      class="panel-action"
      type="button"
      title="Configuración"
      aria-label="Configuración"
      aria-controls="settings-panel"
      :aria-expanded="settingsOpen"
      @click="emit('toggle-settings')"
    >
      <span aria-hidden="true">⚙</span>
    </button>
  </div>
</template>
