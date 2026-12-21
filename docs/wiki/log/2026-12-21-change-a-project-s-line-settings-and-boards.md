## [2026-12-21] build | Change a project's line settings and boards from the Autopilot screen

With one project in scope, the Autopilot inspector's Approved, Setup, Checks, Needs you and Landing stages get a
This project part built from Settings › Projects' own blocks: each board's Autopilot switch (`autopilot.setEnabled`,
with main's first-time confirmation and the board header's blocker), ready worktrees and the setup line in the
readiness panel's words, the checks read only with Accept (`checks.accept`) and gate batches, the project's paths that
need a person, and How work lands, keep both sides and Fix main on its own. An untrusted project shows Trust this
project… instead; with All projects each part asks to pick one. No new IPC; the Settings blocks take an optional
`onSaved` for `autopilot_line_setting_changed`, whose `node` and `setting` enums grew.
See [screen-autopilot](../pages/screen-autopilot.md#a-projects-settings) and [telemetry](../pages/telemetry.md).
