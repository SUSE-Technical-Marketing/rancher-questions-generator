<script setup lang="ts">
import { computed, ref } from 'vue';
import type { Issue } from '@rqg/core';
import { groupsOf, locate, type EditQuestion } from './model';

const props = defineProps<{ issues: Issue[] }>();
const questions = defineModel<EditQuestion[]>({ required: true });
const selected = defineModel<string | undefined>('selected');

const dragId = ref<string>();
const overId = ref<string>();

const groups = computed(() => groupsOf(questions.value));
const issuesFor = (v: string) => props.issues.filter((i) => i.variable === v);

function inGroup(g: string) {
  return questions.value.filter((q) => (q.group || 'General') === g);
}

function move(id: string, delta: number) {
  const loc = locate(questions.value, id);
  if (!loc) return;
  const to = loc.index + delta;
  if (to < 0 || to >= loc.list.length) return;
  const [q] = loc.list.splice(loc.index, 1);
  loc.list.splice(to, 0, q);
}

function remove(id: string) {
  const loc = locate(questions.value, id);
  if (!loc) return;
  loc.list.splice(loc.index, 1);
  if (selected.value === id) selected.value = undefined;
}

function onDrop(targetId: string) {
  const from = dragId.value;
  dragId.value = overId.value = undefined;
  if (!from || from === targetId) return;
  const src = locate(questions.value, from);
  const dst = locate(questions.value, targetId);
  if (!src || !dst) return;
  // Only reorder within the same list (top level or the same parent's subquestions).
  if (src.list !== dst.list) return;
  const [q] = src.list.splice(src.index, 1);
  const target = locate(questions.value, targetId)!;
  // Dropping onto a question in another group moves it into that group.
  if (!src.parent) q.group = questions.value[target.index]?.group ?? q.group;
  target.list.splice(target.index, 0, q);
}
</script>

<template>
  <div class="question-list">
    <p v-if="!questions.length" class="muted empty">
      No questions yet. Add values from the tree, use a quick-add template, or load a chart that has a questions.yaml.
    </p>
    <section v-for="g in groups" :key="g" class="group">
      <h3>{{ g }}</h3>
      <ol>
        <template v-for="q in inGroup(g)" :key="q._id">
          <li
            :class="{ selected: selected === q._id, over: overId === q._id, dragging: dragId === q._id }"
            draggable="true"
            @dragstart="dragId = q._id"
            @dragend="dragId = overId = undefined"
            @dragover.prevent="overId = q._id"
            @drop.prevent="onDrop(q._id)"
            @click="selected = q._id"
          >
            <span class="grip" aria-hidden="true">⋮⋮</span>
            <span class="main">
              <span class="label">{{ q.label || q.variable || '(unnamed)' }}</span>
              <span class="mono muted var">{{ q.variable }}</span>
            </span>
            <span class="badge">{{ q.type }}</span>
            <span v-if="q.show_if" class="badge" :title="`show_if: ${q.show_if}`">if</span>
            <span v-for="i in issuesFor(q.variable).slice(0, 1)" :key="i.message" :class="['dot', i.level]" :title="i.message">!</span>
            <span class="actions">
              <button class="btn icon" :aria-label="`Move ${q.variable} up`" @click.stop="move(q._id, -1)">↑</button>
              <button class="btn icon" :aria-label="`Move ${q.variable} down`" @click.stop="move(q._id, 1)">↓</button>
              <button class="btn icon" :aria-label="`Remove ${q.variable}`" @click.stop="remove(q._id)">✕</button>
            </span>
          </li>
          <li
            v-for="s in q.subquestions ?? []"
            :key="s._id"
            class="sub"
            :class="{ selected: selected === s._id, over: overId === s._id }"
            draggable="true"
            @dragstart="dragId = s._id"
            @dragend="dragId = overId = undefined"
            @dragover.prevent="overId = s._id"
            @drop.prevent="onDrop(s._id)"
            @click="selected = s._id"
          >
            <span class="grip" aria-hidden="true">↳</span>
            <span class="main">
              <span class="label">{{ s.label || s.variable }}</span>
              <span class="mono muted var">{{ s.variable }}</span>
            </span>
            <span class="badge">{{ s.type }}</span>
            <span v-for="i in issuesFor(s.variable).slice(0, 1)" :key="i.message" :class="['dot', i.level]" :title="i.message">!</span>
            <span class="actions">
              <button class="btn icon" :aria-label="`Move ${s.variable} up`" @click.stop="move(s._id, -1)">↑</button>
              <button class="btn icon" :aria-label="`Move ${s.variable} down`" @click.stop="move(s._id, 1)">↓</button>
              <button class="btn icon" :aria-label="`Remove ${s.variable}`" @click.stop="remove(s._id)">✕</button>
            </span>
          </li>
        </template>
      </ol>
    </section>
  </div>
</template>

<style scoped>
.question-list {
  overflow: auto;
  min-height: 0;
}
.empty {
  padding: 24px 8px;
  text-align: center;
}
.group h3 {
  font-size: 13px;
  font-weight: 600;
  margin: 16px 4px 6px;
  color: var(--rqg-muted);
}
ol {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 4px;
}
li {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--rqg-surface);
  border: 1px solid var(--rqg-border);
  border-radius: var(--rqg-radius);
  padding: 6px 8px;
  cursor: pointer;
}
li.sub {
  margin-left: 24px;
}
li.selected {
  background: var(--rqg-selected);
  border-color: var(--rqg-accent);
}
li.over {
  box-shadow: 0 -2px 0 var(--rqg-accent);
}
li.dragging {
  opacity: 0.5;
}
.grip {
  color: var(--rqg-muted);
  cursor: grab;
  width: 14px;
  text-align: center;
}
.main {
  flex: 1;
  min-width: 0;
  display: grid;
}
.label {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.var {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dot {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 12px;
  font-weight: 600;
}
.dot.error {
  background: var(--rqg-error-bg);
  color: var(--rqg-error);
}
.dot.warning {
  background: var(--rqg-warning-bg);
  color: var(--rqg-warning);
}
.actions {
  display: flex;
  opacity: 0;
}
li:hover .actions,
li.selected .actions,
li:focus-within .actions {
  opacity: 1;
}
</style>
