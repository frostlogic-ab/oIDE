## [2026-12-22] build | Extension host code can ask the person in a native dialog

Host code could not ask anything, so an extension could not get a yes before it installs, downloads or deletes. API 1.1.0
adds `ctx.ui.confirm`, answered in main through `confirmNative` (`services/extension-dialogs.ts`): the dialog always names the
asking extension and its package, fields have limits, and one dialog per extension is open at a time. A command's 15 s
clock stands still meanwhile, and an answer after the host code stopped is dropped. `ctx.ui.openExternal` opens https pages
in the system browser ([extensions](../pages/extensions.md), [security](../pages/security.md)).

`extensions.runProjectCommand` now waits for the orchestrator's countdown like `extensions.runCommand`, because it can
reach such a question. No telemetry change: no built-in extension asks yet; the first that does can count its answers.
