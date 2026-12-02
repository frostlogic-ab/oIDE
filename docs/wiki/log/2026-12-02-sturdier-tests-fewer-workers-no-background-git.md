## [2026-12-02] build | Sturdier tests: fewer workers, no background git

The verification gate failed `pnpm test` three rounds running on a branch that did not touch the failing
tests: 2 to 27 timeouts per run, mostly real-git tests in `packages/git` and `pr-watch.test.ts`, plus
EPERM on temp cleanup and an agy replay-log ENOENT, a different set each run. Each file passed alone in
2-4 s per test. Cause: one Vitest worker per logical CPU (31 on a 32-thread machine), each spawning real
git, node and replayer processes, oversubscribed the machine, more so with other agents running.

- `vitest.config.ts`: `maxWorkers` is half the logical CPUs, never below Vitest's default on a small
  machine (a 4-core CI runner keeps 3).
- `test/setup/env.ts`: `maintenance.auto=false`, `gc.auto=0` for every git a test starts
  (`GIT_CONFIG_COUNT`), so no detached `git maintenance` competes or holds a repository open.
- `pr-watch.test.ts`: temp cleanup retries longer and never fails the test, as `packages/git/test/helpers.ts`.
- `acp/driver.test.ts`: the held-prompt test waits for `session/new` instead of a fixed 400 ms.

Before: default runs took 90-323 s with 2-11 failures. After: 101 s with none, and two full suites at once
both passed (158 s each). No timeout was raised and no test skipped. Page: [testing](../pages/testing.md).
