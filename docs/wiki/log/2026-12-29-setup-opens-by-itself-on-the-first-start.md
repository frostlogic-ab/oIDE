## [2026-12-29] build | Setup opens by itself on the first start

A new person no longer starts on an empty Agents screen: the first window of a new profile opens on setup, once. The window
asks `setup.claimOpen` before it draws anything. The privacy question waits until setup was left, in every window, then opens
without a restart, and the first teaching tips come after it.

- A file or a tapped notification that opened oIDE wins: setup then waits in the status bar.
- Reloading or closing the page with setup counts as leaving it. Without that, the question and the tab would have waited
  until oIDE was started again, which on a web server can be months.
- `first_start` is gone from `setup_opened`: it could never be sent, as nobody has consented by then. The bare screen view `/setup` counts first starts.
- E2E launches set `OIDE_E2E_SETUP=left`; `setup.spec.ts` asks for a first start.
- `whats-new.spec.ts` counts its versions back from the newest. It named 0.10.0, which fell off the list of 20 with 1.16.0.

Pages: [setup](../pages/setup.md), [telemetry](../pages/telemetry.md), [desktop-shell](../pages/desktop-shell.md),
[windows](../pages/windows.md), [web-mode](../pages/web-mode.md), [testing](../pages/testing.md).
