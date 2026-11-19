import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Custom UI is served from a sub-path inside an iframe: relative asset URLs, output where manifest.yml points.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: 'build', emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 2000 },
});
