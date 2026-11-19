import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@retract/engine': fileURLToPath(new URL('./packages/engine/src/index.ts', import.meta.url)) } },
  // DB-backed suites create a database and run every migration in beforeAll; DDL on a loaded TiDB is slow.
  test: { include: ['test/**/*.test.ts'], testTimeout: 60000, hookTimeout: 120000 },
});
