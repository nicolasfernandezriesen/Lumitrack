<script setup>
defineProps({
  /** { label: string, entries: Array<{ id, label }>, style: object, item: object } | null */
  menu: { type: Object, default: null },
});

/** `select(item, entryId)`: el elemento del menú y la opción elegida. */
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
        v-for="entry in menu.entries"
        :key="entry.id"
        type="button"
        class="search-context-menu-item"
        role="menuitem"
        @click="emit('select', menu.item, entry.id)"
      >
        {{ entry.label }}
      </button>
    </div>
  </Teleport>
</template>
