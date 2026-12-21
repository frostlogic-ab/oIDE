## [2026-12-21] build | Change the line's settings from its stages on the Autopilot screen

The Autopilot screen's inspector edits the settings that shape each stage in place: Dispatch (limits, accounts,
Pause every board), Build (agent CLI, techniques on by default, budget per card), Checks, Review, the send-back edges
(now selectable like the stages: Send back at most) and Landing's parts that are not per project. The rows are moved
out of Settings › Agents into `screens/Settings/autopilotRows.tsx` and used by both screens, so labels, ranges and
validation messages are one implementation; `CompactRows` draws them narrow. Settings › Agents gains a Landing heading
(anchor `agent-landing`) over Fix pull requests, How work lands and Keep current. New renderer event
`autopilot_line_setting_changed { node, setting }`, enums only.

Pages: [screen-autopilot](../pages/screen-autopilot.md#changing-the-line),
[screen-settings](../pages/screen-settings.md#the-same-rows-on-the-autopilot-screen),
[telemetry](../pages/telemetry.md).
