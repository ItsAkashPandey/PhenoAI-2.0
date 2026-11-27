// Dev-only server for rendering the 3D icons: `npx vite --config tools/icons/vite.config.js`,
// open the page, and each icon is posted back here and written to tools/icons/out as PNG.
// tools/icons/convert.py then makes the WebP and AVIF files the site serves.
import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'out');

export default defineConfig({
  root: here,
  server: { port: 5179, strictPort: true },
  plugins: [{
    name: 'save-icons',
    configureServer(server) {
      server.middlewares.use('/__save', (req, res) => {
        const name = new URL(req.url, 'http://localhost').searchParams.get('name') || '';
        if (req.method !== 'POST' || !/^[a-z0-9-]+\.png$/.test(name)) { res.statusCode = 400; res.end('bad request'); return; }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          fs.mkdirSync(out, { recursive: true });
          fs.writeFileSync(path.join(out, name), Buffer.concat(chunks));
          res.end('saved');
        });
      });
    },
  }],
});
