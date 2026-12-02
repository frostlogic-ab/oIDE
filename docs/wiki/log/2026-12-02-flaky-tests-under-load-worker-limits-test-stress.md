## [2026-12-02] build | Flaky tests under load: worker limits, test:stress, Windows replace-while-open

Measured checks run `pnpm test` up to twice at once beside working agents, and four agents reported
timeouts under load that passed alone. A new `pnpm test:stress` (`tools/test-stress.mjs`: the suite
several times at once, optionally with busy-looping "hog" threads, failing on any failure or any
difference between runs) found 43 failures in 3 rounds of two runs plus 16 hog threads on a 32-CPU
Windows machine. Fixed at the cause; a timeout was raised only where the work is genuinely slow:

- Worker limits in `vitest.config.ts`: a third of the CPUs, a quarter when `OIDE_CHECK_RUN=1`, which
  `ChecksService` now sets on every check command ([verification](../pages/verification.md)).
- A product bug: on Windows a rename cannot replace a file any handle has open, so an artifact write
  (a board card move) failed with `EPERM` while a reader had `board.json` open. The store's atomic
  writes now retry briefly on Windows (`renameReplacing`).
- Wall-clock dependence in fake-claude's `slow` scenario, the ACP driver's hold-first-prompt test and
  the M2 soak test's launch count.
- Four blocks of genuinely slow tests (local git push/fetch/clone; whole-service integration suites)
  get 60 s, each with a comment saying why; a temp-folder cleanup tolerates a moment of `EPERM`.

Details, the causes and the rules for new tests:
[testing](../pages/testing.md#load-and-flakes). No telemetry change: this is test infrastructure and a
store retry, and the existing check-run events already measure outcomes.
