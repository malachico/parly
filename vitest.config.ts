import { readdirSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

/** Unit suites that never touch the database — runnable without MongoDB.
 * A suite needs the DB exactly when it imports ./helpers (testDb and friends), so new suites sort themselves. */
const testDir = new URL('./test/', import.meta.url);
const pureTests = readdirSync(testDir)
  .filter((f) => f.endsWith('.test.ts') && !/from ['"]\.\/helpers(\.js)?['"]/.test(readFileSync(new URL(f, testDir), 'utf8')))
  .map((f) => `test/${f}`);

const shared = {
  testTimeout: 30_000,
  hookTimeout: 30_000,
  // Billing and other Mongo writes land after the response; 1s (the default) is too short for them on a busy CI runner.
  expect: { poll: { timeout: 10_000 } },
  // No GCE metadata server locally; stops google-auth probing it.
  env: { METADATA_SERVER_DETECTION: 'none' },
};

export default defineConfig({
  resolve: { alias: { '@': new URL('./web', import.meta.url).pathname } },
  test: {
    // ponytail: modest coverage floors in CI (55/50/40/55); raise as suite coverage grows
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.d.ts'],
      thresholds: {
        lines: 55,
        functions: 50,
        branches: 40,
        statements: 55,
      },
    },
    projects: [
      {
        test: {
          ...shared,
          name: 'pure',
          include: pureTests,
        },
      },
      {
        test: {
          ...shared,
          name: 'mongo',
          include: ['test/**/*.test.ts'],
          exclude: pureTests,
          globalSetup: ['test/globalSetup.ts'],
        },
      },
    ],
  },
});
