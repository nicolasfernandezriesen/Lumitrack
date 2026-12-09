<script setup>
import "../styles/views/settings-panel.css";

defineProps({
  open: { type: Boolean, default: false },
  showFps: { type: Boolean, default: false },
  perfProfile: { type: String, default: "alto" },
  isCustomProfile: { type: Boolean, default: false },
  isAutoRecommended: { type: Boolean, default: false },
  applyingProfile: { type: Boolean, default: false },
  fpsCap: { type: Number, default: 30 },
  barCount: { type: Number, default: 100 },
  barGlow: { type: String, default: "full" },
  backdropBlur: { type: Boolean, default: true },
  /** El modal de confirmación del reinicio está abierto (el switch no persiste). */
  resetConfirmOpen: { type: Boolean, default: false },
});

const emit = defineEmits([
  "toggle-fps",
  "set-profile",
  "set-setting",
  "request-reset",
]);

const PROFILE_OPTIONS = [
  {
    id: "alto",
    label: "Alto",
    description: "Más barras, efectos completos y mayor caché.",
  },
  {
    id: "medio",
    label: "Medio",
    description: "Equilibrio entre calidad visual y consumo.",
  },
  {
    id: "bajo",
    label: "Bajo",
    description: "Menos barras y menos precarga para PCs modestas.",
  },
];

// 0 = sin límite (sigue el refresco de la pantalla).
const FPS_CAP_OPTIONS = [
  { value: 15, label: "15" },
  { value: 20, label: "20" },
  { value: 30, label: "30" },
  { value: 60, label: "60" },
  { value: 0, label: "Sin límite" },
];

const BAR_COUNT_OPTIONS = [60, 80, 100];

const BAR_GLOW_OPTIONS = [
  { value: "full", label: "Completo" },
  { value: "low", label: "Bajo" },
];
</script>

<template>
  <div
    id="settings-panel"
    class="top-panel"
    :class="{ hidden: !open }"
    role="dialog"
    aria-label="Configuración"
    :aria-hidden="!open"
  >
    <h2>Configuración</h2>

    <div class="setting-block setting-block--profile">
      <div class="setting-row">
        <div class="setting-copy">
          <span class="setting-label">Perfil de rendimiento</span>
          <span v-if="isAutoRecommended" class="setting-badge">
            Recomendado para tu PC
          </span>
          <span v-else-if="isCustomProfile" class="setting-badge setting-badge--muted">
            Personalizado
          </span>
        </div>
        <div class="setting-controls">
          <span class="setting-help">
            <button
              class="setting-help-button"
              type="button"
              aria-label="Información sobre los perfiles de rendimiento"
              aria-describedby="profile-setting-description"
            >
              i
            </button>
            <span
              id="profile-setting-description"
              class="setting-tooltip setting-tooltip--wide"
              role="tooltip"
            >
              <span
                v-for="option in PROFILE_OPTIONS"
                :key="option.id"
                class="setting-tooltip-line"
              >
                <strong>{{ option.label }}:</strong> {{ option.description }}
              </span>
            </span>
          </span>
        </div>
      </div>
      <div
        class="profile-options"
        role="radiogroup"
        aria-label="Perfil de rendimiento"
        :aria-disabled="applyingProfile"
      >
        <button
          v-for="option in PROFILE_OPTIONS"
          :key="option.id"
          class="profile-option"
          :class="{ 'is-active': !isCustomProfile && perfProfile === option.id }"
          type="button"
          role="radio"
          :aria-checked="!isCustomProfile && perfProfile === option.id"
          :disabled="applyingProfile"
          @click="emit('set-profile', option.id)"
        >
          {{ option.label }}
        </button>
      </div>
    </div>

    <div class="setting-row">
      <div class="setting-copy">
        <span class="setting-label">Mostrar FPS</span>
      </div>
      <div class="setting-controls">
        <span class="setting-help">
          <button
            class="setting-help-button"
            type="button"
            aria-label="Información sobre Mostrar FPS"
            aria-describedby="fps-setting-description"
          >
            i
          </button>
          <span
            id="fps-setting-description"
            class="setting-tooltip"
            role="tooltip"
          >
            Ver los fotogramas por segundo en tiempo real.
          </span>
        </span>
        <button
          class="setting-switch"
          :class="{ 'is-on': showFps }"
          type="button"
          role="switch"
          aria-label="Mostrar FPS"
          :aria-checked="showFps"
          @click="emit('toggle-fps', !showFps)"
        >
          <span class="setting-switch-thumb"></span>
        </button>
      </div>
    </div>

    <div class="setting-row setting-row--spaced">
      <div class="setting-copy">
        <label class="setting-label" for="fps-cap-select">Bloquear FPS</label>
      </div>
      <div class="setting-controls">
        <span class="setting-help">
          <button
            class="setting-help-button"
            type="button"
            aria-label="Información sobre Bloquear FPS"
            aria-describedby="fps-cap-setting-description"
          >
            i
          </button>
          <span
            id="fps-cap-setting-description"
            class="setting-tooltip"
            role="tooltip"
          >
            Limita los fotogramas por segundo del visualizador. Menos FPS
            consumen menos CPU y GPU.
          </span>
        </span>
        <select
          id="fps-cap-select"
          class="setting-select"
          :value="fpsCap"
          @change="emit('set-setting', 'fpsCap', Number($event.target.value))"
        >
          <option
            v-for="option in FPS_CAP_OPTIONS"
            :key="option.value"
            :value="option.value"
          >
            {{ option.label }}
          </option>
        </select>
      </div>
    </div>

    <div class="setting-row setting-row--spaced">
      <div class="setting-copy">
        <label class="setting-label" for="bar-count-select">Cantidad de barras</label>
      </div>
      <div class="setting-controls">
        <span class="setting-help">
          <button
            class="setting-help-button"
            type="button"
            aria-label="Información sobre Cantidad de barras"
            aria-describedby="bar-count-setting-description"
          >
            i
          </button>
          <span
            id="bar-count-setting-description"
            class="setting-tooltip"
            role="tooltip"
          >
            Cantidad de barras del visualizador. Con menos barras se dibuja
            menos y se gana fluidez.
          </span>
        </span>
        <select
          id="bar-count-select"
          class="setting-select"
          :value="barCount"
          @change="emit('set-setting', 'barCount', Number($event.target.value))"
        >
          <option v-for="value in BAR_COUNT_OPTIONS" :key="value" :value="value">
            {{ value }}
          </option>
        </select>
      </div>
    </div>

    <div class="setting-row setting-row--spaced">
      <div class="setting-copy">
        <label class="setting-label" for="bar-glow-select">Brillo de las barras</label>
      </div>
      <div class="setting-controls">
        <span class="setting-help">
          <button
            class="setting-help-button"
            type="button"
            aria-label="Información sobre Brillo de las barras"
            aria-describedby="bar-glow-setting-description"
          >
            i
          </button>
          <span
            id="bar-glow-setting-description"
            class="setting-tooltip"
            role="tooltip"
          >
            Completo: sombreado difuso en cada barra. Bajo: brillo
            simplificado que usa mucha menos GPU.
          </span>
        </span>
        <select
          id="bar-glow-select"
          class="setting-select"
          :value="barGlow"
          @change="emit('set-setting', 'barGlow', $event.target.value)"
        >
          <option
            v-for="option in BAR_GLOW_OPTIONS"
            :key="option.value"
            :value="option.value"
          >
            {{ option.label }}
          </option>
        </select>
      </div>
    </div>

    <div class="setting-row setting-row--spaced">
      <div class="setting-copy">
        <span class="setting-label">Desenfoque del fondo</span>
      </div>
      <div class="setting-controls">
        <span class="setting-help">
          <button
            class="setting-help-button"
            type="button"
            aria-label="Información sobre Desenfoque del fondo"
            aria-describedby="backdrop-blur-setting-description"
          >
            i
          </button>
          <span
            id="backdrop-blur-setting-description"
            class="setting-tooltip"
            role="tooltip"
          >
            Desenfoca lo que queda detrás de paneles y ventanas. Desactivado
            usa un fondo semitransparente y ahorra GPU.
          </span>
        </span>
        <button
          class="setting-switch"
          :class="{ 'is-on': backdropBlur }"
          type="button"
          role="switch"
          aria-label="Desenfoque del fondo"
          :aria-checked="backdropBlur"
          @click="emit('set-setting', 'backdropBlur', !backdropBlur)"
        >
          <span class="setting-switch-thumb"></span>
        </button>
      </div>
    </div>

    <div class="setting-row setting-row--spaced setting-row--danger">
      <div class="setting-copy">
        <span class="setting-label">Reiniciar algoritmo</span>
      </div>
      <div class="setting-controls">
        <span class="setting-help">
          <button
            class="setting-help-button"
            type="button"
            aria-label="Información sobre Reiniciar algoritmo"
            aria-describedby="reset-setting-description"
          >
            i
          </button>
          <span
            id="reset-setting-description"
            class="setting-tooltip setting-tooltip--wide"
            role="tooltip"
          >
            Al activarla se elimina todo tu historial de música hasta la
            fecha (escuchadas, BPM y demás datos) y se reinician las
            recomendaciones de la app, dejándola como si fuera la primera
            vez de uso. Esta acción no se puede deshacer.
          </span>
        </span>
        <!-- Nunca queda activado: solo abre el modal de confirmación. -->
        <button
          class="setting-switch"
          :class="{ 'is-on': resetConfirmOpen }"
          type="button"
          role="switch"
          aria-label="Reiniciar algoritmo"
          aria-haspopup="dialog"
          :aria-checked="resetConfirmOpen"
          @click="emit('request-reset')"
        >
          <span class="setting-switch-thumb"></span>
        </button>
      </div>
    </div>
  </div>
</template>
