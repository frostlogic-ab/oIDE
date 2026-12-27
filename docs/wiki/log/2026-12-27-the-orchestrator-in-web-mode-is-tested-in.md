## [2026-12-27] build | The orchestrator in web mode is tested in a real browser

Every end-to-end test launched the Electron app, so a desktop-only check could break the orchestrator on a server
without a failing test. `apps/desktop/e2e/web-app.ts` starts the built web server with a throwaway profile and the fake
CLI and opens it in the machine's own Chrome, Chromium or Edge; `web-orchestrator.spec.ts` goes through Settings, a typed
request, both ends of a countdown, a drive and its pause, and a restart ([web-mode](../pages/web-mode.md#end-to-end-tests)).

- The e2e job in CI and `pnpm e2e` now run `build:web`, which adds the server build to `build` (under a second).
- The web server reads `OIDE_AGY_PATH` and `OIDE_CODEX_PATH` as the desktop app does. It ignored them, so a test server
  would have looked for the real agy and Codex CLIs of the machine.
