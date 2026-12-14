## [2026-12-14] build | Integration tests wait for a removed worktree to go instead of asserting it at once

TODO: what changed and why. Link the pages it touched as ../pages/<page>.md.
Card "Flaky: warm-worktrees test expects a removed agent's worktree to be gone at once (Windows)". CI run
49095562319 failed `warm-worktrees.test.ts` on windows-latest because the folder was still on disk right after
`agents.remove(…, true)` returned, which the durable cleanup queue now allows. New `deleted(h, path)` in
`test/integration/harness.ts` waits for the folder to go and runs the queue's retry (or the cleanup tick for a
`wtcleanup:` intent); it replaces the immediate `existsSync(...).toBe(false)` after removes, archives and pool drops in
`warm-worktrees.test.ts` and `archive.test.ts`. Three stub tests in `worktree-cleanup-durable.test.ts` show it passes on
a late or queued delete and fails when the folder is never removed. See [testing](../pages/testing.md).
