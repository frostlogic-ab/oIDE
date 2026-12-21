## [2026-12-21] build | Show triage on the board: Autopilot line, chips, card panel, What triage changed, setting

ADR 0057's triage is now visible where the person works. The board's Autopilot line says "Triaging 3 approved
cards…", counts cards that wait for triage or need the person after it, and on a triage problem reads "Triage
stopped: <reason>" with **Triage again** (new user-only IPC `autopilot.triageAgain`); clicking it (or Open triage)
opens the board's Agent panel on the triage conversation. Queue cards show **Triaging** and **Needs you** chips, and
Next only on a card triaged ready. The card panel shows the verdict, the note as plain text, **Approve as it is**
(`artifacts.boardApprove` with `ready`) and **What triage changed** since the approved board version. Settings ›
Agents › Autopilot (and the Autopilot screen's Dispatch inspector) has the switch; the readiness Limits station
names it; the status bar's popover uses the same line; `?autopilot=triage` simulates a round in the dev build.
Pages: [autopilot](../pages/autopilot.md#ui), [kanban-boards](../pages/kanban-boards.md#ui),
[screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md) (setting key `triage`).
