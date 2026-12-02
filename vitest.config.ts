import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

/**
 * Workers: half the logical CPUs on a big machine, never fewer than Vitest's own default gives a small
 * one (a 4-core CI runner keeps its 3). Many files drive real processes (git, tools/fake-claude, the agy
 * and codex replayers), and each worker then keeps several cores busy: one worker per logical CPU
 * oversubscribed a 32-thread machine so badly that tests of 2 to 4 seconds hit the 20 second limit,
 * a different few on every run. `--maxWorkers` on the command line still wins.
 */
const cpus = availableParallelism();
const maxWorkers = Math.max(Math.min(cpus - 1, 3), Math.floor(cpus / 2), 1);

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'packages/*/test/**/*.test.ts', 'tools/*/test/**/*.test.ts', 'apps/desktop/src/**/*.test.{ts,tsx}', 'extensions/*/src/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', 'apps/desktop/e2e/**'],
    environment: 'node',
    setupFiles: ['./test/setup/env.ts'],
    testTimeout: 20000,
    maxWorkers,
  },
});
