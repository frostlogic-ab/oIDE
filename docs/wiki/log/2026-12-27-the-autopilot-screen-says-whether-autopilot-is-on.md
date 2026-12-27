## [2026-12-27] build | The Autopilot screen says whether Autopilot is on, and why it waits

The screen drew the stages and past runs but not whether Autopilot was on, and its empty state offered "Switch Autopilot on
for a board…" even when it was, leading to the whole Artifacts list.

- [Under the heading](../pages/screen-autopilot.md#is-it-on-and-why-it-waits): one line per board with Autopilot on in the
  scope (name as a link, state in the board header's words), Resume while paused, or "Autopilot is off" with the project's
  boards to open. `BoardStates.tsx`; it follows `autopilot.changed`.
- With no runs in the range and Autopilot on, the empty state gives the reason nothing has started. The switch-on button is gone.
- The Autopilot store has `loaded`, so the screen never says "off" before main has answered.
- Telemetry: Resume there sends `autopilot_line_setting_changed` (`dispatch`, `pause`), as the inspector's switch does.
