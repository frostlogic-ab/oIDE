## [2026-12-09] build | Autopilot readiness: an Accounts station to choose the account pool

Autopilot readiness has an eleventh station, **Accounts** (before Limits): it says which CLIs and Claude Code
accounts Autopilot starts on, ready with one sign-in only, ready on Spawn's default or a pool (round robin or
least usage, with each member's usage), and missing when every member is signed out or the pool fell back
because its accounts were removed or its CLIs are no longer found. Its Choose… opens the pool picker inline,
the panel's one exception to "opens the place a person changes it"; Settings › Agents › Autopilot shows the
same picker (`AutopilotPoolPicker`, model in `lib/autopilotPool.ts`). Telemetry: `accounts` in
`autopilot_readiness_action`, `autopilot_readiness_opened.ready` up to 11, and a new main-side `pool_saved
{ pick, size }`. Pages: [autopilot](../pages/autopilot.md#setup-readiness),
[screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md).
