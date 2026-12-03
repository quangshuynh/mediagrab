import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests run against the real Chromium build installed by
 * Playwright with the unpacked extension loaded (see tests/e2e/harness.ts).
 */
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 3,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  globalSetup: './tests/e2e/global-setup.ts',
  outputDir: 'test-results',
  use: { trace: 'retain-on-failure' },
  webServer: {
    command: 'node tests/server/serve.mjs',
    url: 'http://127.0.0.1:4173/',
    reuseExistingServer: !process.env.CI,
    stdout: 'ignore',
    stderr: 'pipe',
  },
  projects: [
    { name: 'e2e', testIgnore: /screenshots\.spec\.ts/ },
    { name: 'screenshots', testMatch: /screenshots\.spec\.ts/ },
    // Measurements, not pass/fail checks: run alone with `npm run perf`.
    { name: 'perf', testDir: 'tests/perf' },
    // The release package itself: run with `npm run test:package` after `npm run package`.
    { name: 'package', testDir: 'tests/package' },
  ],
});
