<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';

defineProps<{ title: string; wide?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const box = ref<HTMLElement>();
let before: Element | null = null;

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    emit('close');
  }
}
onMounted(async () => {
  before = document.activeElement;
  window.addEventListener('keydown', onKey, true);
  await nextTick();
  box.value?.querySelector<HTMLElement>('input, textarea, select, button.primary')?.focus();
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey, true);
  (before as HTMLElement | null)?.focus?.();
});
</script>

<template>
  <div class="scrim" @mousedown.self="emit('close')">
    <div ref="box" class="modal rqg" :class="{ wide }" role="dialog" aria-modal="true" :aria-label="title">
      <header>
        <h2>{{ title }}</h2>
        <button class="btn icon" aria-label="Close" @click="emit('close')">✕</button>
      </header>
      <div class="body">
        <slot />
      </div>
      <footer v-if="$slots.footer">
        <slot name="footer" />
      </footer>
    </div>
  </div>
</template>

<style scoped>
.scrim {
  position: fixed;
  inset: 0;
  background: rgb(12 50 44 / 45%);
  display: grid;
  place-items: center;
  z-index: 50;
  padding: 16px;
}
.modal {
  width: min(520px, 100%);
  max-height: calc(100vh - 32px);
  display: flex;
  flex-direction: column;
  background: var(--rqg-surface);
  color: var(--rqg-text);
  border-radius: 10px;
  box-shadow: 0 20px 60px rgb(0 0 0 / 30%);
  border: 1px solid var(--rqg-border);
}
.modal.wide {
  width: min(760px, 100%);
}
header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 18px 6px;
}
h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 600;
}
.body {
  padding: 8px 18px 12px;
  overflow: auto;
  display: grid;
  gap: 12px;
}
footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px 16px;
  border-top: 1px solid var(--rqg-border);
}
</style>
