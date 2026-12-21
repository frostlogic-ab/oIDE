## [2026-12-21] build | Vitest from apps/desktop uses the root config

`apps/desktop/vitest.config.ts` merges the root `vitest.config.ts` and sets `root` to the repository, so
`pnpm exec vitest run src/main/…` started in apps/desktop gets the 20 s timeout, `test/setup/env.ts` and the worker
limit instead of Vitest's defaults (four "flaky" 5 s timeout cards had this one cause). `pnpm test` at the root runs the
same 606 files as before. [testing](../pages/testing.md) says to run unit tests from the root with path filters.
