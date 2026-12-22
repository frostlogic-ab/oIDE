## [2026-12-22] build | Each Vitest run has its own temp folder

The temp folder of one computer held 1.38 million entries left by test runs (42 % of them the git config folder that
`test/setup/env.ts` makes for every test file), and file-writing tests timed out there. A `globalSetup`
(`test/setup/run-temp.ts`) now gives each run its own `oide-vt-XXXXXX` folder, points `TEMP`, `TMP` and `TMPDIR` at it
and deletes it at the end; the next run deletes folders older than a day that killed runs left. Entries from before
this change are not touched. See [testing](../pages/testing.md#load-and-flakes).
