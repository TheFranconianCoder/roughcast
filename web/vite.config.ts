import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  plugins: [svelte()],
  build: {
    outDir: '../internal/web/dist',
    // Vite/Rolldown on some bind mounts races its own emptyOutDir deletion against the first
    // hashed asset write. Clean the generated assets explicitly in the Taskfile instead.
    emptyOutDir: false,
    target: 'es2022',
    sourcemap: false,
  },
  server: {
    port: 5174,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:47801',
    },
  },
});
