## [2026-12-22] build | Extension host code follows projects and their file changes

Extension API 1.1.0 (an addition: `^1.0.0` manifests still load). `ctx.projects.list()` / `onChange` /
`onFilesChanged` give host code the projects it is on for, changes to that list, and changed files of the
main checkout of trusted ones, in 500 ms batches with relative paths (`paths: null` over 1,000).
`ctx.extension.storagePath` is a writable folder per extension in oIDE's user data, deleted on uninstall.
Nothing about a project where the extension is off crosses the channel.

The checkout watcher (`WatchFn`, `GitService.onCheckoutChange`) now passes the changed paths, or null when it
reports an error (it lost events), which used to be ignored. An `onStartup` extension starts when it is
turned on or updated, not only when oIDE starts. No telemetry event: nothing here is something a person does.

Pages: [extensions](../pages/extensions.md).
