## [2026-12-21] build | Orchestrator top bar button and panel

The orchestrator (ADR 0059) got its top bar button (`components/frame/OrchestratorButton.tsx`, on every screen, accent
with a glow ring, a look per state, hold for push-to-talk) and its panel (`components/orchestrator/`): its transcript
with action lines that link to what it touched, a text box that starts it when it is off, Stop (Esc twice), a
drive/background toggle for the next request, and a pin that makes it a right sidebar. New renderer event
`orchestrator_panel`. `ORCHESTRATOR_HELLO` and `ORCHESTRATOR_RESTART_NOTE` moved to `@oide/protocol` so the panel can
leave them out. Pages: [orchestrator](../pages/orchestrator.md#the-top-bar-button),
[desktop-shell](../pages/desktop-shell.md#screens-and-the-frame), [telemetry](../pages/telemetry.md).
