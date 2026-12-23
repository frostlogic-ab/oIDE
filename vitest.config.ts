import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

// Worker limits (wiki testing.md, "Load and flakes"). Vitest's default is one worker per CPU but one,
// and many tests start processes (git, fake-claude, node): a run that fills every core starves its
// own children, and timeouts follow. A third of the CPUs by default, so two runs at once still leave
// room for the agents beside them; a quarter when oIDE runs the suite as a measured check (ChecksService
// sets OIDE_CHECK_RUN=1), where up to two runs share the machine with working agents. Measured with
// `pnpm test:stress` (wiki testing.md). `--maxWorkers` on the command line still wins.
const cpus = availableParallelism();
const checkRun = process.env.OIDE_CHECK_RUN === '1';
const maxWorkers = Math.max(2, Math.floor(cpus / (checkRun ? 4 : 3)));

// The M2 soak starts CLI processes without a pause for a minute. On a 4-CPU machine (GitHub's runners, 2 workers)
// the git tests in the other worker ran up to 20x slower and hit their time limit. Vitest starts the largest files
// first, so a soak started last has only files of a few milliseconds beside it, then runs alone (wiki testing.md).
class SoakLast extends BaseSequencer {
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const isSoak = (f: TestSpecification) => f.moduleId.endsWith('/test/gates/m2-soak.test.ts');
    const sorted = await super.sort(files);
    return [...sorted.filter((f) => !isSoak(f)), ...sorted.filter(isSoak)];
  }
}

// The gate batches soak (wiki testing.md › Gate batches soak) runs only when it is named (`pnpm vitest run
// test/gates/gate-batch-soak.test.ts`, its own step in CI): it keeps git busy for a minute, which slows the files beside
// it in `pnpm test` and the gate's own check run (`pnpm test:check`) that agents' work waits on, and they slow it.
const GATE_BATCH_SOAK = 'test/gates/gate-batch-soak.test.ts';
const soakNamed = process.argv.some((a) => a.replace(/\\/g, '/').includes('gate-batch-soak'));

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'packages/*/test/**/*.test.ts', 'tools/*/test/**/*.test.ts', 'apps/desktop/src/**/*.test.{ts,tsx}', 'extensions/*/src/**/*.test.ts', 'test/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', 'apps/desktop/e2e/**', ...(soakNamed ? [] : [GATE_BATCH_SOAK])],
    environment: 'node',
    // One temp folder per run, deleted at its end (wiki testing.md, "Load and flakes").
    globalSetup: ['./test/setup/run-temp.ts'],
    setupFiles: ['./test/setup/env.ts'],
    // Vitest empties every CSS import. The kit's tokens, read as text (`?raw`), stay: contrast tests check the real colours.
    css: { include: [/\/packages\/ui\/src\/tokens\.css\?raw$/] },
    testTimeout: 20000,
    maxWorkers,
    sequence: { sequencer: cpus <= 4 ? SoakLast : BaseSequencer },
  },
});
