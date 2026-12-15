import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { envVar } from './packages/shared/src/app.ts';

// One test runner for the whole workspace. Daemon tests run in Node; UI tests
// (added by workstreams) can opt into jsdom per file with `// @vitest-environment jsdom`.
export default defineConfig({
  resolve: {
    alias: {
      '@aieditor/shared/version': fileURLToPath(new URL('./packages/shared/src/version.ts', import.meta.url)),
      '@aieditor/shared': fileURLToPath(new URL('./packages/shared/src/index.ts', import.meta.url)),
    },
  },
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'packages/*/test/**/*.test.ts',
      'apps/*/src/**/*.test.ts',
      'scripts/**/*.test.ts',
    ],
    environment: 'node',
    testTimeout: 20_000,
    // A daemon under test must never start the agent CLIs installed on this computer (it did: account
    // reads of the real `kimi`, left running). Tests that need another launch pass their own env.
    env: { [envVar('MOCK_AGENTS')]: '1' },
    // A full run starts one ~0.4 GB worker per CPU core. Several agents testing at once filled the memory of
    // a 24 GB machine (about 300 workers) until macOS restarted it, so a local run uses at most four.
    ...(process.env.CI ? {} : { maxWorkers: 4 }),
  },
});
