## [2026-12-06] build | Merge answers before the worktree delete

Board card "Merge takes a very long time": with Settings › Agents › Clean up "Right away", `git.mergeLocal`
awaited the archive, and the archive awaited `fs.rm` of the whole agent worktree, `node_modules` included
(tens of thousands of files; seconds to minutes on Windows, plus its retries on held files). Merge's button
spun the whole time, so it looked stuck.

Now `GitService.mergeIntoMainCheckout` archives the agent with `deleteWorktree: false` and answers; the
worktree and branch are removed after, in the background (`removeWorktreeOf`, tracked so shutdown waits a
capped moment for it). The archived row turns to "worktree removed" with an `agents.archived` update. The
`merged:<id>` record is now kept for "Right away" too, until the delete settles, and `sweepMerged` finishes
an interrupted one on the next start. The local landing queue (ADR 0038) goes through the same path, so it
no longer waits on deletes either. Merged-PR archiving (PR watch) is unchanged: it runs in the background.

Telemetry: `agent_merged` gains `duration_ms` (the IPC router now passes each command's handler time to
observers), to see whether Merge still keeps people waiting.

Pages: [desktop-shell](../pages/desktop-shell.md), [testing](../pages/testing.md),
[telemetry](../pages/telemetry.md).
