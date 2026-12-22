## [2026-12-22] build | Autopilot warns when approved cards wait too long

From 16 to 21 December approved cards sat for days with Autopilot paused, off or oIDE closed, and nothing said so. An
approved card that has waited 4 hours by the wait ledger (blocked time left out, closed time counted; a blocked card only
when nobody works on its blockers) now shows on `AutopilotBoardStatus.longWait`, in the status bar (amber, also while
paused), its popover and the board line's tooltip, and in one warning toast per board and reason with **Open board**
(`notify` gets `openArtifact`). The first evaluation after a start warns again, through the start-up notices. A board
switched off while cards waited is warned about once. It only tells: nothing starts or changes. New telemetry event:
`autopilot_long_wait`. Updated: [autopilot](../pages/autopilot.md#cards-that-wait-too-long),
[telemetry](../pages/telemetry.md).
