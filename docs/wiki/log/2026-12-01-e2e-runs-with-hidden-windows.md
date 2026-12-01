## [2026-12-01] build | E2E runs with hidden windows

`pnpm e2e` opened a window per spec on the developer's desktop and took focus each time. Electron has no
headless mode, so e2e now sets `OIDE_E2E_HIDDEN=1` (unpackaged builds only): windows are created hidden and
out of the taskbar, the calls that would show or focus them are no-ops, desktop notifications are skipped,
and Chromium switches keep hidden windows rendering so Playwright can drive them. `OIDE_E2E_HEADED=1`
brings the windows back. All 54 e2e tests pass hidden on Windows. See [testing](../pages/testing.md).
