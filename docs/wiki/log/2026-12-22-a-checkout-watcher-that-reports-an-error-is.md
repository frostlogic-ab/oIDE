## [2026-12-22] build | A checkout watcher that reports an error is started again

After a backend error `@parcel/watcher` drops its callbacks, but `GitService` still counted the checkout as
watched, so diff counts, `git.changed`, quick open and extensions' file changes stopped until a restart.
`WatchFn` now has a separate `onError`; `GitService` closes the dead watcher, watches again with growing waits
(1 s to 5 min), says `isWatching: false` meanwhile and reports one change once it is back.
No telemetry event: the log line (`file watcher stopped`) is enough to diagnose it.
Pages: [git-worktrees](../pages/git-worktrees.md), [extensions](../pages/extensions.md), [reliability](../pages/reliability.md).
