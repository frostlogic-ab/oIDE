## [2026-12-27] build | The orchestrator runs in web mode, by typing

ADR 0059 Decision 11 had left web mode out. Now (amendments to ADR 0059 and ADR 0025):

- `orchestrator.*` answers on a server as on the desktop, and the orchestrator starts with the server. The server's router is
  made before the services and set as `ctx.invoke`, so `oide_invoke`, `cards_approve` and `project_status` work.
- Its button, panel, pinned sidebar and toasts show in the browser. After a dropped event stream its status, plans, waiting
  prompt and thread are loaded again, and a countdown whose end was missed goes away.
- Voice follows what main reports (`useVoiceAvailable`): no push to talk on the button, one line in Settings. The voice
  cards only have to report it available. The drive banner has its own card.
- Found on the way, on the desktop too: pressing Cancel on the countdown with the panel open closed the panel, which moved
  the pill away before the click landed, and the step ran. A press on the pill no longer closes the panel.

Checked in a real browser against the built server with the fake CLI: two tabs, a cancelled and an expired countdown, a
dropped stream, a server restart. Pages: [orchestrator](../pages/orchestrator.md), [web-mode](../pages/web-mode.md),
[screen-settings](../pages/screen-settings.md), [voice-out](../pages/voice-out.md), [desktop-shell](../pages/desktop-shell.md).
