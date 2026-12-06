import { defineConfig } from 'vite';

export default defineConfig({
  optimizeDeps: { exclude: ['@relate/relate-wasm'] },
  build: { target: 'es2022' },
});
