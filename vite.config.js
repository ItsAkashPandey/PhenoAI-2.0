import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const pages = ['index', 'explore', 'studio', 'contribute', 'about', 'account', 'admin', '404'];

export default defineConfig({
  base: process.env.BASE_PATH || '/PhenoAI-2.0/',
  build: {
    target: 'es2022',
    rollupOptions: {
      input: Object.fromEntries(pages.map((p) => [p, resolve(__dirname, p === 'index' || p === '404' ? `${p}.html` : `${p}/index.html`)])),
    },
    chunkSizeWarningLimit: 1200,
  },
  worker: { format: 'es' },
});
