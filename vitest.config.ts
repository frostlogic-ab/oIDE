import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

// Worker limits (wiki testing.md, "Load and flakes"). Vitest's default is one worker per CPU but one,
// and many tests start processes (git, fake-claude, node): a run that fills every core starves its
// own children, and timeouts follow. A third of the CPUs by default, so two runs at once still leave
// room for the agents beside them; a quarter when oIDE runs the suite as a measured check (ChecksService
// sets OIDE_CHECK_RUN=1), where up to two runs share the machine with working agents. Measured with
// `pnpm test:stress` (wiki testing.md). `--maxWorkers` on the command line still wins.
const cpus = availableParallelism();
const checkRun = process.env.OIDE_CHECK_RUN === '1';
const maxWorkers = Math.max(2, Math.floor(cpus / (checkRun ? 4 : 3)));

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
