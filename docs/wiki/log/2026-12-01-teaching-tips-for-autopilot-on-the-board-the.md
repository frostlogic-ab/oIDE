## [2026-12-01] build | Teaching tips for Autopilot on the board, the Wall and the status bar

Four one-time teaching tips (the existing `OnceTip`, no new component, store or setting) teach the
Autopilot controls used every day after the switch-on dialog (ADR 0039): `board.autopilot-next` on a
queue card's "Next" chip, `board.autopilot-holding` on the board header's state line when it gives a
holding reason that clears on its own (`autopilotHolding`), `status.autopilot` on the status bar's
Pause (pressing it closes the tip as `acted` and pauses), and `wall.started-by-autopilot` on a tile's
"Started by Autopilot" badge. The board and status-bar tips only show with Autopilot on ("Starts next"
also not while paused, untrusted or signed out, when nothing would start). Pages:
[design-system](../pages/design-system.md#current-tips), [autopilot](../pages/autopilot.md#ui).
Telemetry: no new event; `tip_closed` covers the new ids through `TIP_IDS`.
