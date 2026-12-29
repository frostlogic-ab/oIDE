## [2026-12-29] build | Unfinished setup waits in the status bar and the command bar

Skipping setup costs nothing: it stays as a tab in the status bar (a chip on a phone), "Setup 2 of 6 done". A click goes on at the first step that
is not done, × hides it in every window, and it goes by itself once all six are done. The command bar has Set up oIDE.

- Someone who used oIDE before setup existed has no tab until they switch the reminder on in Settings › Setup. It then shows at once: the card asks
  that setup was left first, but that switch would do nothing for who never opened setup.
- The tab's tip (`setup.resume`) replaces the one on Settings (`settings.intro`). Who saw either never gets the other.
- The tab and the minimized Spawn draft share `DockTab.tsx`; on a narrow bar both drop their icon, so that neither lies over the other's ×.
- `setup_opened` tells the two new ways in apart: `status_bar` and `command_bar`.

Pages: [setup](../pages/setup.md), [desktop-shell](../pages/desktop-shell.md), [design-system](../pages/design-system.md), [phone](../pages/phone.md),
[telemetry](../pages/telemetry.md).
