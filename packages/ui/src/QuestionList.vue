<script setup lang="ts">
import { nextTick, ref, watch } from 'vue';
import type { Issue } from '@rqg/core';
import type { EditQuestion } from './model';
import { dependentsOf, headOf, isTopPageCopy, moveQuestion, onTopPage, sectionOf, showIfVariables, type DropTarget } from './sections';

const props = defineProps<{
  issues: Issue[];
  /** Ordered section names; the first is the top page. */
  sections: string[];
  /** Section to put into rename mode (e.g. right after creating it); seq makes repeats trigger. */
  editSection?: { name: string; seq: number };
  /**
   * Blueprint components: offer "add to the setup form" on every question.
   * `prefix` is the component's chart name; `has` holds qualified variables the setup form already asks.
   */
  setup?: { prefix: string; has: Set<string> };
}>();
const emit = defineEmits<{
  rename: [from: string, to: string];
  moveSection: [name: string, delta: number];
  removeSection: [name: string];
  pin: [id: string];
  unpin: [id: string];
  remove: [id: string];
  move: [id: string, delta: number];
  toSetup: [id: string];
}>();
const inSetup = (v: string) => !!props.setup?.has.has(`${props.setup.prefix}.${v}`);
const questions = defineModel<EditQuestion[]>({ required: true });
const selected = defineModel<string | undefined>('selected');

const top = () => props.sections[0];
const issuesFor = (v: string) => props.issues.filter((i) => i.variable === v);
/** The section's questions, without the ones listed under their group's question. */
const inSection = (s: string) => questions.value.filter((q) => sectionOf(q) === s && !headOf(questions.value, q));
const countIn = (s: string) => questions.value.filter((q) => sectionOf(q) === s).length;
const deps = (q: EditQuestion) => dependentsOf(questions.value, q);
/** "when type is NodePort or LoadBalancer" for show_if="service.type=NodePort||service.type=LoadBalancer". */
function when(q: EditQuestion): string {
  const parts = (q.show_if ?? '').split(/&&|\|\|/).map((t) => t.trim().replace(/^[^=!]+/, ''));
  const values = parts.map((p) => (p.startsWith('!=') ? `not ${p.slice(2)}` : p.replace(/^=/, '')));
  return `when ${showIfVariables(q.show_if)[0]?.split('.').pop()} is ${values.join(' or ')}`;
}

// Renaming: click a section name to edit it.
const renaming = ref<string>();
const draft = ref('');
const renameInput = ref<HTMLInputElement[]>();
async function startRename(s: string) {
  renaming.value = s;
  draft.value = s;
  await nextTick();
  renameInput.value?.[0]?.select();
}
function commitRename() {
  if (renaming.value !== undefined && draft.value.trim() && draft.value.trim() !== renaming.value) emit('rename', renaming.value, draft.value.trim());
  renaming.value = undefined;
}
watch(
  () => props.editSection,
  async (s) => {
    if (!s) return;
    await nextTick(); // the new section renders first
    startRename(s.name);
  },
);

// Drag and drop: onto a question (insert before it) or onto a section (append).
const dragId = ref<string>();
const over = ref<string>();
function drop(target: DropTarget) {
  const id = dragId.value;
  dragId.value = over.value = undefined;
  if (id) moveQuestion(questions.value, id, target);
}
function dragStart(e: DragEvent, id: string) {
  dragId.value = id;
  e.dataTransfer?.setData('text/plain', id);
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
}
</script>

<template>
  <div class="question-list" @dragend="dragId = over = undefined">
    <section
      v-for="(s, si) in sections"
      :key="s"
      class="section"
      :class="{ top: si === 0, over: over === 'section:' + s }"
      @dragover.prevent="over = 'section:' + s"
      @drop.prevent="drop({ section: s })"
    >
      <header>
        <input
          v-if="renaming === s"
          ref="renameInput"
          v-model="draft"
          class="rename"
          :aria-label="`Rename section ${s}`"
          @keydown.enter.prevent="commitRename"
          @keydown.esc.prevent="renaming = undefined"
          @blur="commitRename"
        />
        <button v-else class="name" :title="'Rename section'" @click="startRename(s)">{{ s }}</button>
        <span v-if="si === 0" class="badge top-badge" title="The first page of the install form. Put the most-changed settings here.">Top page</span>
        <span class="muted count">{{ countIn(s) }}</span>
        <span class="spacer" />
        <span class="section-actions">
          <button v-if="si > 1" class="btn icon" :aria-label="`Move section ${s} up`" @click="emit('moveSection', s, -1)">↑</button>
          <button v-if="si > 0 && si < sections.length - 1" class="btn icon" :aria-label="`Move section ${s} down`" @click="emit('moveSection', s, 1)">↓</button>
          <button
            v-if="si > 0"
            class="btn icon"
            :disabled="countIn(s) > 0"
            :title="countIn(s) ? 'Move or remove its questions first' : 'Remove section'"
            :aria-label="`Remove section ${s}`"
            @click="emit('removeSection', s)"
          >
            ✕
          </button>
        </span>
      </header>
      <ol>
        <template v-for="q in inSection(s)" :key="q._id">
          <li
            :class="{ selected: selected === q._id, over: over === q._id, dragging: dragId === q._id }"
            draggable="true"
            @dragstart.stop="dragStart($event, q._id)"
            @dragover.prevent.stop="over = q._id"
            @drop.prevent.stop="drop({ beforeId: q._id })"
            @click="selected = q._id"
          >
            <span class="grip" aria-hidden="true">⋮⋮</span>
            <span class="main">
              <span class="label">{{ q.label || q.variable || '(unnamed)' }}</span>
              <span class="mono muted var">{{ q.variable }}</span>
            </span>
            <span v-if="isTopPageCopy(questions, q, top())" class="badge link" title="Linked copy: edits stay in sync with the original">linked</span>
            <span class="badge">{{ q.type }}</span>
            <span v-if="q.subquestions?.length" class="badge" :title="`${q.subquestions.length} subquestion(s)`">+{{ q.subquestions.length }}</span>
            <span v-if="q.show_if" class="badge" :title="`show_if: ${q.show_if}`">if</span>
            <span v-for="i in issuesFor(q.variable).slice(0, 1)" :key="i.message" :class="['dot', i.level]" :title="i.message">!</span>
            <button
              v-if="setup && q.variable"
              class="to-setup"
              :class="{ on: inSetup(q.variable) }"
              :disabled="inSetup(q.variable)"
              :title="inSetup(q.variable) ? 'Already in the Blueprint setup form' : `Add to the Blueprint setup form as ${setup.prefix}.${q.variable}`"
              :aria-label="inSetup(q.variable) ? `${q.variable} is in the Blueprint setup form` : `Add ${q.variable} to the Blueprint setup form`"
              @click.stop="emit('toSetup', q._id)"
            >
              {{ inSetup(q.variable) ? '✓ setup' : '+ setup' }}
            </button>
            <span class="actions">
              <button
                v-if="si > 0 || isTopPageCopy(questions, q, top())"
                class="btn icon pin"
                :class="{ on: onTopPage(questions, q, top()) }"
                :aria-pressed="onTopPage(questions, q, top())"
                :title="onTopPage(questions, q, top()) ? `Remove from ${top()}` : `Also show on ${top()}`"
                @click.stop="onTopPage(questions, q, top()) ? emit('unpin', q._id) : emit('pin', q._id)"
              >
                ★
              </button>
              <button class="btn icon" :aria-label="`Move ${q.variable} up`" @click.stop="emit('move', q._id, -1)">↑</button>
              <button class="btn icon" :aria-label="`Move ${q.variable} down`" @click.stop="emit('move', q._id, 1)">↓</button>
              <button class="btn icon" :aria-label="`Remove ${q.variable}`" @click.stop="emit('remove', q._id)">✕</button>
            </span>
          </li>
          <li
            v-for="sq in q.subquestions ?? []"
            :key="sq._id"
            class="sub"
            :class="{ selected: selected === sq._id, over: over === sq._id, dragging: dragId === sq._id }"
            draggable="true"
            @dragstart.stop="dragStart($event, sq._id)"
            @dragover.prevent.stop="over = sq._id"
            @drop.prevent.stop="drop({ beforeId: sq._id })"
            @click="selected = sq._id"
          >
            <span class="grip" aria-hidden="true">↳</span>
            <span class="main">
              <span class="label">{{ sq.label || sq.variable }}</span>
              <span class="mono muted var">{{ sq.variable }}</span>
            </span>
            <span class="badge">{{ sq.type }}</span>
            <span v-for="i in issuesFor(sq.variable).slice(0, 1)" :key="i.message" :class="['dot', i.level]" :title="i.message">!</span>
            <button
              v-if="setup && sq.variable"
              class="to-setup"
              :class="{ on: inSetup(sq.variable) }"
              :disabled="inSetup(sq.variable)"
              :title="inSetup(sq.variable) ? 'Already in the Blueprint setup form' : `Add to the Blueprint setup form as ${setup.prefix}.${sq.variable}`"
              :aria-label="inSetup(sq.variable) ? `${sq.variable} is in the Blueprint setup form` : `Add ${sq.variable} to the Blueprint setup form`"
              @click.stop="emit('toSetup', sq._id)"
            >
              {{ inSetup(sq.variable) ? '✓ setup' : '+ setup' }}
            </button>
            <span class="actions">
              <button
                class="btn icon pin"
                :class="{ on: onTopPage(questions, sq, top()) }"
                :aria-pressed="onTopPage(questions, sq, top())"
                :title="onTopPage(questions, sq, top()) ? `Remove from ${top()}` : `Also show on ${top()}`"
                @click.stop="onTopPage(questions, sq, top()) ? emit('unpin', sq._id) : emit('pin', sq._id)"
              >
                ★
              </button>
              <button class="btn icon" :aria-label="`Move ${sq.variable} up`" @click.stop="emit('move', sq._id, -1)">↑</button>
              <button class="btn icon" :aria-label="`Move ${sq.variable} down`" @click.stop="emit('move', sq._id, 1)">↓</button>
              <button class="btn icon" :aria-label="`Remove ${sq.variable}`" @click.stop="emit('remove', sq._id)">✕</button>
            </span>
          </li>
          <li
            v-for="d in deps(q)"
            :key="d._id"
            class="sub dep"
            :class="{ selected: selected === d._id, over: over === d._id, dragging: dragId === d._id }"
            draggable="true"
            :title="`Part of the ${q.label || q.variable} group: shown ${when(d)}`"
            @dragstart.stop="dragStart($event, d._id)"
            @dragover.prevent.stop="over = d._id"
            @drop.prevent.stop="drop({ beforeId: d._id })"
            @click="selected = d._id"
          >
            <span class="grip" aria-hidden="true">⤷</span>
            <span class="main">
              <span class="label">{{ d.label || d.variable }}</span>
              <span class="mono muted var">{{ d.variable }}</span>
            </span>
            <span class="badge when">{{ when(d) }}</span>
            <span class="badge">{{ d.type }}</span>
            <span v-for="i in issuesFor(d.variable).slice(0, 1)" :key="i.message" :class="['dot', i.level]" :title="i.message">!</span>
            <span class="actions">
              <button class="btn icon" :aria-label="`Remove ${d.variable}`" @click.stop="emit('remove', d._id)">✕</button>
            </span>
          </li>
        </template>
        <li v-if="!inSection(s).length" class="empty-drop muted">
          {{ si === 0 ? 'Star (★) a question to also show it here, or drag one in.' : 'Drag questions here.' }}
        </li>
      </ol>
    </section>
  </div>
</template>

<style scoped>
.question-list {
  overflow: auto;
  min-height: 0;
}
.section {
  border-radius: var(--rqg-radius);
  padding: 4px 4px 8px;
  margin-bottom: 6px;
}
.section.over {
  background: var(--rqg-selected);
}
.section.top {
  background: var(--rqg-surface-2);
  border: 1px solid var(--rqg-border);
}
header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 4px 6px;
  min-height: 28px;
}
.name {
  border: 0;
  background: none;
  padding: 2px 4px;
  margin-left: -4px;
  font-weight: 600;
  font-size: 14px;
  cursor: text;
  border-radius: 4px;
}
.name:hover {
  background: var(--rqg-surface);
  box-shadow: inset 0 0 0 1px var(--rqg-border);
}
.rename {
  max-width: 240px;
  padding: 2px 6px !important;
  font-weight: 600;
}
.top-badge {
  background: var(--rqg-selected);
  border-color: var(--rqg-accent);
}
.count {
  font-size: 12px;
}
.spacer {
  flex: 1;
}
.section-actions {
  display: flex;
  opacity: 0;
}
header:hover .section-actions,
header:focus-within .section-actions {
  opacity: 1;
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
li.empty-drop {
  justify-content: center;
  border-style: dashed;
  background: transparent;
  cursor: default;
  font-size: 13px;
  padding: 10px;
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
.badge.link {
  border-color: var(--rqg-accent);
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
.pin.on {
  color: var(--rqg-accent);
  opacity: 1;
}
li:hover .actions,
li.selected .actions,
li:focus-within .actions {
  opacity: 1;
}
.dep .grip {
  color: var(--rqg-accent);
}
.badge.when {
  border-style: dashed;
  max-width: 220px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.to-setup {
  flex: none;
  border: 1px dashed var(--rqg-accent);
  background: none;
  color: var(--rqg-accent-text, var(--rqg-accent));
  border-radius: 10px;
  padding: 0 7px;
  font-size: 11px;
  line-height: 18px;
  cursor: pointer;
  white-space: nowrap;
}
.to-setup:hover:not(:disabled) {
  background: var(--rqg-selected);
  border-style: solid;
}
.to-setup.on {
  border-style: solid;
  border-color: var(--rqg-border);
  color: var(--rqg-muted);
  cursor: default;
}
li:has(.pin.on) .actions {
  opacity: 1;
}
li:has(.pin.on) .actions .btn:not(.pin) {
  visibility: hidden;
}
li:hover:has(.pin.on) .actions .btn:not(.pin),
li.selected:has(.pin.on) .actions .btn:not(.pin) {
  visibility: visible;
}
</style>
