## [2026-12-27] build | Merge into main says when the checks are not accepted yet

Merge into main could be on while the project's checks were declared but not accepted on this computer. Settings and
Autopilot readiness both looked fine, yet nothing could land, and it only showed once finished work was stuck.

- How work lands says "Nothing lands yet: accept this project's checks", with **Review and accept** (`checks.accept`, main's
  native confirmation). Accepted, the line goes without a reload; cancelled, it stays
  ([screen-settings](../pages/screen-settings.md)). The Autopilot screen's Landing stage shows the same block
  ([screen-autopilot](../pages/screen-autopilot.md)).
- The Landing station is `missing` in that state and offers the same action ([autopilot](../pages/autopilot.md)).
- `useAcceptChecks` (`Review/ProjectChecks.tsx`) is the accept flow the checks banner and How work lands share.
- Telemetry: no new event. An accept from the Autopilot screen's Landing stage counts as `autopilot_line_setting_changed`
  with `landing`, `checks_accept`; both values existed ([telemetry](../pages/telemetry.md)).
