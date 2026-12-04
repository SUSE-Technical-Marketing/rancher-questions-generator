<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import type { RepositoryInfo } from '@rqg/core';
import { hostOf, usePlatform, type SecretInfo, type SecretList } from './platform';

const secrets = usePlatform().secrets;

/** Pick a Kubernetes Secret for a repository's credentials. Only names reach the browser. */
const props = defineProps<{ repo: RepositoryInfo }>();
const emit = defineEmits<{ changed: [repo: RepositoryInfo] }>();

const host = computed(() => hostOf(props.repo.url));
const list = ref<SecretList>();
const loading = ref(false);
const busy = ref(false);
const error = ref('');
const choice = ref('');
const showAll = ref(false);

const key = (s: { namespace: string; name: string }) => `${s.namespace}/${s.name}`;
const matches = (s: SecretInfo) => !!s.registries?.some((r) => r === host.value || r.endsWith(`.${host.value}`) || host.value.endsWith(`.${r}`));
/** Pull Secrets for this registry first; others only when asked (they may hold other credentials). */
const candidates = computed(() => {
  const all = list.value?.secrets ?? [];
  const good = all.filter(matches);
  const maybe = all.filter((s) => !s.registries?.length); // username/password Secrets: cannot tell the registry
  return showAll.value || !good.length ? [...good, ...maybe, ...all.filter((s) => s.registries?.length && !matches(s))] : good;
});
const hidden = computed(() => (list.value?.secrets?.length ?? 0) - candidates.value.length);

async function load() {
  loading.value = true;
  error.value = '';
  try {
    if (!secrets) throw new Error('Picking a Secret is not available here.');
    list.value = await secrets.list();
    const first = candidates.value[0];
    choice.value = props.repo.secretRef ? key(props.repo.secretRef) : first ? key(first) : '';
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    loading.value = false;
  }
}
onMounted(load);

async function apply(clear = false) {
  busy.value = true;
  error.value = '';
  try {
    const [namespace, ...rest] = choice.value.split('/');
    if (!secrets) return;
    emit('changed', await secrets.use(props.repo.name, clear ? null : { namespace, name: rest.join('/') }));
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
const label = (s: SecretInfo) =>
  `${s.namespace} / ${s.name}${s.registries?.length ? ` (${s.registries.join(', ')})` : s.type === 'kubernetes.io/basic-auth' ? ' (basic auth)' : ' (username/password)'}`;
</script>

<template>
  <div class="secret-picker">
    <p v-if="repo.secretRef" class="using">
      Using Secret <code>{{ repo.secretRef.namespace }}/{{ repo.secretRef.name }}</code>
      <template v-if="!repo.authenticated"> — it has no credentials for {{ host }} any more</template>
      <button class="link" :disabled="busy" @click="apply(true)">Stop using it</button>
    </p>
    <p v-if="loading" class="muted">Looking for Secrets…</p>
    <p v-else-if="list && !list.available" class="muted">
      Picking a Secret is not available: {{ list.reason }}. Run the server with a kubeconfig, or install it in a cluster.
    </p>
    <template v-else-if="list">
      <div v-if="candidates.length" class="row">
        <select v-model="choice" :aria-label="`Secret for ${repo.name}`">
          <option v-for="s in candidates" :key="key(s)" :value="key(s)">{{ label(s) }}</option>
        </select>
        <button class="btn small primary" :disabled="busy || !choice" @click="apply()">Use Secret</button>
      </div>
      <p v-else class="muted">No Secrets with registry credentials in {{ list.where }} ({{ list.cluster }}).</p>
      <small class="muted">
        Secrets in {{ list.where }} ({{ list.cluster }}). Only names are shown; the server reads the credentials for {{ host }}.
        <button v-if="hidden > 0 && !showAll" class="link" @click="showAll = true">Show {{ hidden }} other Secret{{ hidden === 1 ? '' : 's' }}</button>
      </small>
      <p v-for="p in list.problems ?? []" :key="p" class="warn small">{{ p }}</p>
    </template>
    <p v-if="error" class="error-box small">{{ error }}</p>
  </div>
</template>

<style scoped>
.secret-picker {
  display: grid;
  gap: 6px;
  font-size: 12.5px;
}
.secret-picker p {
  margin: 0;
}
.row {
  display: flex;
  gap: 6px;
}
.row select {
  flex: 1;
  min-width: 0;
}
.using code,
code {
  font-family: var(--rqg-mono);
}
.link {
  border: 0;
  background: none;
  padding: 0 0 0 6px;
  color: var(--rqg-link, var(--rqg-accent));
  cursor: pointer;
  font: inherit;
  text-decoration: underline;
}
.warn {
  color: var(--rqg-warning);
}
.small {
  font-size: 12px;
}
</style>
