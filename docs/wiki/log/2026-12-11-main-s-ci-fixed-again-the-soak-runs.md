## [2026-12-11] build | Main's CI fixed again: the soak runs last on small machines

CI on `3adc5fb` failed on windows-latest: `packages/git/test/base-merge.test.ts` hit the 20 s timeout in one test that
usually takes about 1 s. The merge did not touch that file or the code it tests.

- **Cause**: the M2 soak again ([first fix](2026-12-11-main-s-ci-fixed-the-soak-starved-the.md)), although it already ran
  at a lower priority. The git tests took 1-2 s each until the soak started in the other worker, then 3-24 s. Vitest
  starts files by size and these two are nearly the same size, so with 2 workers they almost always overlap.
- **Fix**: on 4 CPUs or fewer, `vitest.config.ts` starts the soak last, beside files that take milliseconds. All 457 test
  files still run; no test, assertion or time limit changed. Larger machines keep Vitest's order. See
  [testing](../pages/testing.md#load-and-flakes).
- **Not fixed here**: on a busy machine the soak can miss its minimum of 48 cycles; filed as a card.
