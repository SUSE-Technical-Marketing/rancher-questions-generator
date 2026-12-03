<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ValueNode } from '@rqg/core';

const props = defineProps<{
  tree: ValueNode[];
  used: Set<string>;
  /** Paths set by something other than the chart (e.g. a blueprint); shown with a marker. */
  marked?: string[];
  markedLabel?: string;
}>();
const emit = defineEmits<{ add: [path: string] }>();

const filter = ref('');
const open = ref(new Set<string>());

function matches(n: ValueNode, f: string): boolean {
  if (!f) return true;
  if (n.path.toLowerCase().includes(f) || n.comment?.toLowerCase().includes(f)) return true;
  return !!n.children?.some((c) => matches(c, f));
}

interface Row {
  node: ValueNode;
  depth: number;
}

const rows = computed<Row[]>(() => {
  const f = filter.value.trim().toLowerCase();
  const out: Row[] = [];
  const only = onlyMarked.value && markedSet.value.size > 0;
  const visit = (nodes: ValueNode[], depth: number) => {
    for (const n of nodes) {
      if (!matches(n, f)) continue;
      if (only && !markedSet.value.has(n.path)) continue;
      out.push({ node: n, depth });
      if (n.children && (f || only || open.value.has(n.path))) visit(n.children, depth + 1);
    }
  };
  visit(props.tree, 0);
  return out;
});

function toggle(path: string) {
  const s = new Set(open.value);
  if (s.has(path)) s.delete(path);
  else s.add(path);
  open.value = s;
}

function preview(n: ValueNode): string {
  if (n.kind === 'object') return `{${n.children?.length ?? 0}}`;
  if (n.kind === 'array') return `[${(n.value as unknown[]).length}]`;
  if (n.kind === 'null') return '~';
  const s = typeof n.value === 'string' ? JSON.stringify(n.value) : String(n.value);
  return s.length > 28 ? s.slice(0, 27) + '…' : s;
}

// A row is marked when it, or anything below it, is set by the blueprint.
const markedSet = computed(() => {
  const s = new Set<string>();
  for (const p of props.marked ?? []) {
    const parts = p.split('.');
    for (let i = 1; i <= parts.length; i++) s.add(parts.slice(0, i).join('.'));
  }
  return s;
});
const onlyMarked = ref(false);

const addable = (n: ValueNode) => n.kind !== 'object' && n.kind !== 'array';
</script>

<template>
  <div class="values-tree">
    <input v-model="filter" type="search" placeholder="Filter values…" aria-label="Filter values" />
    <label v-if="marked?.length" class="only">
      <input v-model="onlyMarked" type="checkbox" />
      <span class="mark" aria-hidden="true" />
      Only values set by the {{ markedLabel ?? 'overlay' }} ({{ marked.length }})
    </label>
    <ul role="tree" aria-label="Chart values">
      <li
        v-for="{ node, depth } in rows"
        :key="node.path"
        role="treeitem"
        :aria-expanded="node.children ? open.has(node.path) || !!filter || onlyMarked : undefined"
        :class="{ used: used.has(node.path) }"
        :style="{ paddingLeft: depth * 14 + 4 + 'px' }"
        :title="node.comment ? `${node.path}\n\n${node.comment}` : node.path"
      >
        <button v-if="node.children" class="twisty" :aria-label="`Toggle ${node.key}`" @click="toggle(node.path)">
          {{ open.has(node.path) || filter || onlyMarked ? '▾' : '▸' }}
        </button>
        <span v-else class="twisty" />
        <span class="key" @click="node.children ? toggle(node.path) : undefined">{{ node.key }}</span>
        <span v-if="markedSet.has(node.path)" class="mark" :title="`Set by the ${markedLabel ?? 'overlay'}`" />
        <span class="val mono muted">{{ preview(node) }}</span>
        <span v-if="used.has(node.path)" class="check" aria-label="Has a question">✓</span>
        <button v-else-if="addable(node)" class="btn icon add" :aria-label="`Add question for ${node.path}`" @click="emit('add', node.path)">
          +
        </button>
      </li>
      <li v-if="!rows.length" class="muted empty">No values match.</li>
    </ul>
  </div>
</template>

<style scoped>
.values-tree {
  display: flex;
  flex-direction: column;
  min-height: 0;
  gap: 8px;
}
ul {
  list-style: none;
  margin: 0;
  padding: 0;
  overflow: auto;
  flex: 1;
}
li {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 4px;
  border-radius: 4px;
  min-height: 28px;
}
li:hover {
  background: var(--rqg-surface-2);
}
.twisty {
  width: 16px;
  flex: none;
  border: 0;
  background: none;
  padding: 0;
  cursor: pointer;
  color: var(--rqg-muted);
}
.key {
  white-space: nowrap;
  cursor: default;
}
.val {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
}
.check {
  color: var(--rqg-accent);
  width: 24px;
  text-align: center;
}
.add {
  width: 24px;
  font-weight: 600;
}
.empty {
  padding: 8px;
}
.mark {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--rqg-link);
  flex: none;
}
.only {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--rqg-muted);
  cursor: pointer;
}
</style>
