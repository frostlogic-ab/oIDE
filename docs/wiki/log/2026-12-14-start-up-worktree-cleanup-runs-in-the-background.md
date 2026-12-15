## [2026-12-14] build | Start-up worktree cleanup runs in the background

The window no longer waits for worktree cleanup at start. `createCoreServices` used to await the pending-delete queue
(one helper delete per folder, a locked one costing a full try), `git worktree prune` plus the orphan scan of every
project one after another, and the archiving of reviewers left from the last run. Now `runStartupCleanup`
(`services/startup-cleanup.ts`) starts with `void` after `agents.restore()` and runs, in order: the queue through
`CleanupScheduler.runAtStart()`, prune and orphan scan of at most 2 projects at a time, then the trash and
archived-agent sweeps. Its notices go to `Services.notices` until the window flushes them, then straight to
`notify`. `ReviewerService.recover` archives leftover reviewers without being awaited. Stale cleanup keys are dropped
synchronously right after restore (`GitService.dropStaleCleanupKeys`), since an archive can now start before the
sweep. `CleanupScheduler.run` waits in a loop, so two runs waiting for the same one no longer both start.
Pages: [git-worktrees](../pages/git-worktrees.md#start-up-cleanup), [reliability](../pages/reliability.md),
[agent-supervisor](../pages/agent-supervisor.md).
