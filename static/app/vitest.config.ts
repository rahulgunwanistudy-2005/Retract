import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  test: { include: ['test/**/*.test.tsx'], setupFiles: ['test/setup.ts'], environment: 'jsdom', css: false, testTimeout: 30000 },
});
