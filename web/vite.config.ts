import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// The UI uses relative URLs ("./assets", "api/…") so it works under any base path,
// including Rancher's service proxy. In development /api is proxied to the Go server.
export default defineConfig({
  base: './',
  plugins: [vue()],
  server: { host: '127.0.0.1', port: 8765, strictPort: true, proxy: { '/api': 'http://127.0.0.1:18080' } },
  build: { outDir: 'dist', emptyOutDir: true, assetsInlineLimit: 0 },
});
