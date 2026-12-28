## [2026-12-28] build | The fix stands beside the reason Autopilot is holding

The board's Autopilot line has its way out next to it: `autopilotHoldAction` maps every hold to one link (Resume all
boards, Change the limit at that limit's own row, Sign in to the CLI that is signed out, Trust, Check main again) or to
nothing when the hold ends by itself, which the tooltip then says. The board status gained `holdUntil` (when a rate limit or
the usage ceiling is known to let go) and `signedOut` (which CLI), so a signed-out Codex is no longer called Claude Code.
Settings has anchors for the four Autopilot limits. A failed Pause or Resume shows its error, in the status bar too.
Telemetry: `autopilot_hold_action`. Updated: [autopilot](../pages/autopilot.md#ui),
[screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md).
