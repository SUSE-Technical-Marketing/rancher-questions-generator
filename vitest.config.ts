import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  test: { environment: 'jsdom', include: ['packages/*/src/**/*.test.ts', 'web/src/**/*.test.ts'], restoreMocks: true },
});
