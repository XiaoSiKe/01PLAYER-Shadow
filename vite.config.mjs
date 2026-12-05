import './shared/app-version.cjs';
import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { compressedAssets } from './scripts/compressed-assets.mjs';
import { fileURLToPath } from 'node:url';

const officialSource = fileURLToPath(new URL('./community/src', import.meta.url));
export default defineConfig({
  base: '/player/',
  plugins: [react(), compressedAssets(), {
    name: 'pdf-text-assets',
    generateBundle() {
      for (const folder of ['cmaps', 'standard_fonts']) {
        const directory = new URL('./node_modules/pdfjs-dist/' + folder + '/', import.meta.url);
        for (const name of readdirSync(directory)) {
          this.emitFile({ type:'asset', fileName:'pdf-assets/' + folder + '/' + name, source:readFileSync(new URL(name,directory)) });
        }
      }
    },
    configureServer(server) {
      server.middlewares.use((req,res,next) => {
        const part = req.url?.match(/^\/(?:player\/)?pdf-assets\/(cmaps|standard_fonts)\/([\w.-]+)$/);
        if (!part || !/\.(bcmap|pfb|ttf)$/.test(part[2])) return next();
        try { res.end(readFileSync(new URL('./node_modules/pdfjs-dist/' + part[1] + '/' + part[2],import.meta.url))); }
        catch { next(); }
      });
    },
  }],
  resolve: {
    alias: { '@official': officialSource },
    dedupe: ['react', 'react-dom'],
  },
});
