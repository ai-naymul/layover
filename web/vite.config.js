import { defineConfig } from 'vite';

export default defineConfig({
  base: './',                                   // works at a domain root and under /layover/ on GitHub Pages
  optimizeDeps: { exclude: ['@relate/relate-wasm'] },
  worker: { format: 'es' },                     // the Relate worker is an ES module in dev and in the build
  build: { target: 'es2022' },
});
