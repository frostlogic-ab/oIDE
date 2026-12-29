## [2026-12-29] build | The readiness panel leads to the project's setup list and back

While one of a project's five parts is not done, the Autopilot readiness panel says "<project> is not fully set up" above its
stations, with Go on with project setup: it opens the setup list on top of the project's settings, also when that list was hidden.
The stations and their count are the same, and a missing part does not stop Autopilot (decision 6 of ADR 0070's design).

A board now passes itself as the way back: every action of the panel that opens Settings, "Trust this project…" beside the
Autopilot switch, and the landing hold's links. Settings › Projects then shows Back to the board, and the readiness panel is open
again when it was. Review shows the same landing hold buttons without a board, so without a way back. `autopilot_readiness_action`
has a new `station` value, `project-setup`.

Pages: [autopilot](../pages/autopilot.md#setup-readiness), [screen-settings](../pages/screen-settings.md#the-way-back),
[telemetry](../pages/telemetry.md).
