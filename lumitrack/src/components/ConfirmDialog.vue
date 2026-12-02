<script setup>
import { nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import "../styles/components/confirm-dialog.css";

const props = defineProps({
  open: { type: Boolean, default: false },
  title: { type: String, default: "" },
  message: { type: String, default: "" },
  confirmLabel: { type: String, default: "Confirmar" },
  cancelLabel: { type: String, default: "Cancelar" },
  /** Acción en curso: bloquea los botones y el cierre. */
  busy: { type: Boolean, default: false },
});

const emit = defineEmits(["confirm", "cancel"]);

const cancelButton = ref(null);
let pressedOnOverlay = false;

function cancel() {
  if (!props.busy) emit("cancel");
}

function onOverlayPointerDown(event) {
  pressedOnOverlay = event.target === event.currentTarget;
}

function onOverlayClick(event) {
  const shouldCancel = pressedOnOverlay && event.target === event.currentTarget;
  pressedOnOverlay = false;
  if (shouldCancel) cancel();
}

function onKeyDown(event) {
  if (!props.open || event.key !== "Escape") return;
  event.stopPropagation();
  cancel();
}

// Foco inicial en "Cancelar": Enter nunca confirma una acción destructiva.
watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) return;
    await nextTick();
    cancelButton.value?.focus();
  },
);

// Fase de captura: ESC cierra solo este diálogo y no a los paneles de debajo.
onMounted(() => document.addEventListener("keydown", onKeyDown, true));
onUnmounted(() => document.removeEventListener("keydown", onKeyDown, true));
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="confirm-overlay"
      @pointerdown="onOverlayPointerDown"
      @click="onOverlayClick"
    >
      <div
        class="confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-message"
      >
        <h2 v-if="title" id="confirm-dialog-title" class="confirm-title">
          {{ title }}
        </h2>
        <p id="confirm-dialog-message" class="confirm-message">{{ message }}</p>
        <div class="confirm-actions">
          <button
            type="button"
            class="confirm-btn confirm-btn--danger"
            :disabled="busy"
            @click="emit('confirm')"
          >
            {{ confirmLabel }}
          </button>
          <button
            ref="cancelButton"
            type="button"
            class="confirm-btn confirm-btn--safe"
            :disabled="busy"
            @click="cancel"
          >
            {{ cancelLabel }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
