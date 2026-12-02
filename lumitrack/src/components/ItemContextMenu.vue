<script setup>
defineProps({
  /** { label: string, style: object, item: object } | null */
  menu: { type: Object, default: null },
});

const emit = defineEmits(["select"]);
</script>

<template>
  <Teleport to="body">
    <div
      v-if="menu"
      class="search-context-menu"
      role="menu"
      :aria-label="menu.label"
      :style="menu.style"
    >
      <button
        type="button"
        class="search-context-menu-item"
        role="menuitem"
        @click="emit('select', menu.item)"
      >
        {{ menu.label }}
      </button>
    </div>
  </Teleport>
</template>
