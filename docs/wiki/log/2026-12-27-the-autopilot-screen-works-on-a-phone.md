## [2026-12-27] build | The Autopilot screen works on a phone

Half of the drawn line showed on a phone, and a tap on a stage opened the inspector outside the screen.
[screen-autopilot](../pages/screen-autopilot.md#on-a-phone) describes what it is now.

- The line is one column of full-width stages (`LineColumn.tsx`), with each arrow written on the stage it leaves. The drawing from 700px up is as it was.
- The inspector is a sheet; Runs and changes opens it without a stage, and Show on the line closes it on a run or a comparison.
- Agents are a list in their stage's sheet, not larger marks: a mark's name is in a tooltip, which a finger does not get.
- The reason Autopilot waits stands under each board's line instead of in a tooltip.
- Radio and checkbox labels in the rows shared with Settings (pool, reviewer CLI, landing, fix pull requests, extensions) and the Add button of the paths a person merges are finger-sized on touch.
- `phone-autopilot.spec.ts`. Not checked on a real iPhone or Android phone.
- No telemetry event: the actions are the ones already counted (`autopilot_run_opened`, `autopilot_line_setting_changed`,
  `autopilot_line_compared`).
