## [2026-12-02] build | No background git in tests

On the budget-per-card branch the verification gate failed `pnpm test` three rounds running on tests the
branch did not touch: real-git timeouts in `packages/git` and `pr-watch.test.ts`, EPERM on temp cleanup
and an agy replay-log ENOENT, a different set each run. Main fixed the worker oversubscription in the
meantime (worker limits, `pnpm test:stress`, 60 s for the genuinely slow blocks, the agy driver's wait),
and this branch kept that. It adds two things main did not cover:

- `test/setup/env.ts`: `maintenance.auto=false` and `gc.auto=0` for every git a test starts (through
  `GIT_CONFIG_COUNT`). Each commit, fetch or merge otherwise leaves a detached `git maintenance run --auto`
  that competes for CPU and can hold a temp repository open when the test deletes it.
- `pr-watch.test.ts`: the real-repo `openPr` block's temp cleanup retries longer and never fails the test
  (its EPERM followed the timeouts), as `packages/git/test/helpers.ts` and `file-search.test.ts` do.

Page: [testing](../pages/testing.md).
