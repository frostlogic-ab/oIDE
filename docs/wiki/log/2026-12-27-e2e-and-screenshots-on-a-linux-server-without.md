## [2026-12-27] build | E2E and screenshots on a Linux server without a display

Agents on a server without Xvfb could not launch oIDE: Electron exits with "Missing X server or $DISPLAY". `launchApp`
(`apps/desktop/e2e/app.ts`) now passes `--ozone-platform=headless` on Linux when there is no `DISPLAY` or
`WAYLAND_DISPLAY`, so specs and screenshots work with nothing to install; CI still runs under `xvfb-run`.
[Testing](../pages/testing.md#linux-server-without-a-display) says how to take a screenshot, where to save it so the
person can see it, and what still needs Xvfb. `files-search.spec.ts` no longer fails when a toast closes by itself
while the test dismisses it (the keychain notice, on a machine with no keyring).
