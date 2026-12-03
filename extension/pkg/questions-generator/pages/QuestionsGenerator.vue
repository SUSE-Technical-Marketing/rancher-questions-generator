<script setup lang="ts">
import { provide } from 'vue';
import { PLATFORM, QuestionsApp } from '@rqg/app';
import { rancherPlatform } from '../platform';
import pkg from '../package.json';

provide(PLATFORM, rancherPlatform(`extension ${ pkg.version }`));
</script>

<template>
  <div class="rqg-host">
    <QuestionsApp />
  </div>
</template>

<style>
/*
 * The generator's design tokens, mapped to Rancher's theme so it follows
 * Rancher's light and dark modes.
 */
.rqg-host {
  --rqg-font: inherit;
  --rqg-bg: var(--body-bg);
  --rqg-surface: var(--box-bg, var(--body-bg));
  --rqg-surface-2: var(--sortable-table-accent-bg, var(--body-bg));
  --rqg-border: var(--border);
  --rqg-text: var(--body-text);
  --rqg-muted: var(--muted);
  --rqg-primary: var(--primary);
  --rqg-primary-text: var(--primary-text);
  --rqg-accent: var(--primary);
  --rqg-selected: var(--primary-light-bg, var(--accent-btn));
  --rqg-link: var(--link);
  --rqg-error: var(--error);
  --rqg-error-bg: var(--error-banner-bg, transparent);
  --rqg-warning: var(--warning);
  --rqg-warning-bg: var(--warning-banner-bg, transparent);
  --rqg-radius: var(--border-radius, 4px);
  --rqg-shadow: none;

  /* Fill Rancher's main area. */
  height: calc(100vh - var(--header-height, 55px));
  margin: -20px;
  background: var(--rqg-bg);
}
</style>
