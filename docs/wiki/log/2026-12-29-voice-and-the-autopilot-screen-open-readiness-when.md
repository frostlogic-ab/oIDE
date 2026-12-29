## [2026-12-29] build | Voice and the Autopilot screen open readiness when a station is missing

Decision 6 of the setup design: Autopilot goes on while something is missing, and the readiness check opens. The board's
own switch did that already; asking the orchestrator and the switch on the Autopilot screen did not.

- **Orchestrator**: after `autopilot.setEnabled` switched a board on, main reads its stations. While one is missing the
  answer names them (`missing`), and in drive mode the window goes on from the Autopilot screen to the board with its
  readiness panel. Background mode moves nothing ([orchestrator](../pages/orchestrator.md#drive-or-background)).
- **`ui_open { target: 'readiness', id }`** opens that panel, for "show me what is missing".
- **Autopilot screen**: a board's switch opens the board with the panel in the same case
  ([screen-autopilot](../pages/screen-autopilot.md#a-projects-settings)).
- Declined in the first-time dialog, neither opens it. `autopilot_readiness_opened` gains the `from` values
  `autopilot_screen` and `orchestrator` ([telemetry](../pages/telemetry.md)).
