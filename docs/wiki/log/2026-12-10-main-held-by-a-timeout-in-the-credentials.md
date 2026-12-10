## [2026-12-10] build | Main held by a timeout in the credentials scan

Autopilot held `main` at `45eb72e` because the Test check failed there, while CI passed on the same commit.
The card's excerpt did not name the failing test. One of four full runs reproduced a failure:
`test/no-credentials.test.ts` timed out on a busy machine, because it read 1,100 files one by one in a fresh
worktree. It now overlaps its reads. Two passing tests (`round2-logs`, `archive`) printed expected errors
that made oIDE take any failed run, a timeout included, for a code failure; they now capture and assert them.
See [testing](../pages/testing.md#load-and-flakes).
