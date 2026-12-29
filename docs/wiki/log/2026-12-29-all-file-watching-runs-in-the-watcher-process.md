## [2026-12-29] build | All file watching runs in the watcher process

`GitService` now watches through `main/watcher/` ([ADR 0071](../../adr/0071-file-watching-runs-in-its-own-process.md)) on the desktop and
in web mode, so main never loads `@parcel/watcher` (guard: `test/parcel-watcher-one-place.test.ts`) and a freeze of it no longer stops
oIDE. `Platform.forkWatcher` starts the child, both builds write `watch-worker.js`, and `parcelWatch` is gone. A first subscribe that
fails with `WatcherLostError` is tried again instead of dropped. Quit ends the child right after `git.dispose()` began. Each lost child is
logged with its reason and sent as an opt-in error report (`file-watcher`).
Checked by hand on the built web server (Linux): the child is the server's own, the server's memory map has no watcher library, a
killed child is replaced after 1 s, and SIGTERM ends both in under 0.1 s, also with a stopped child.
See [reliability › The file watcher process](../pages/reliability.md#the-file-watcher-process).
