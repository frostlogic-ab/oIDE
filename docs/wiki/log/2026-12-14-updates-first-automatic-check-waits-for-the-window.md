## [2026-12-14] build | Updates: first automatic check waits for the window to load

The first background update check used to fire 15 s after `createServices`, so on a slow start it
(loading electron-updater, the GitHub request, a possible download) could land while the window was
still loading. `UpdaterService` now takes an `afterStartup` promise; main resolves it on the first
window's `did-finish-load`, and the first check is armed 15 s after that. The 6-hour interval and
Check now (menu or Settings) are unchanged and work at once. `start()` never loads electron-updater.
See [packaging](../pages/packaging.md).
