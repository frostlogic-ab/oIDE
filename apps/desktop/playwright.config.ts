import { defineConfig } from '@playwright/test';

/** Electron end-to-end tests. Run `pnpm --filter @oide/desktop e2e` (builds first). */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  // Below the time limit of the job in ci.yml: a run that GitHub cuts off never says which tests failed, or why.
  globalTimeout: process.env.CI ? 40 * 60_000 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  outputDir: './test-results',
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
});
