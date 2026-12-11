## [2026-12-10] decision | Max running is one limit for the whole computer

Max running was a limit per CLI account (ADR 0024), so Autopilot's account pool (round robin or least usage) ran
Max running × the number of members: Max running 5 and two subscriptions ran 10 agents. It is now one limit for the
whole computer ([ADR 0024 amendment 2026-12-10](../../adr/0024-max-running-per-account.md#amendment-2026-12-10-one-limit-for-the-whole-computer),
[ADR 0039](../../adr/0039-autopilot-dispatch.md) amendment): the supervisor's `pump()` and `wake()` count
`runningCount()` across every Claude Code account, Codex and Antigravity, first come first served; the governor's
`no_slot` holds every start once that total is reached or while any agent is queued for a slot. Rate limit, sign-in,
usage ceiling and Autopilot's pace stay per account. Artifact agents still hold no slot. Pages updated:
[agent-supervisor](../pages/agent-supervisor.md), [autopilot](../pages/autopilot.md),
[claude-accounts](../pages/claude-accounts.md), [screen-settings](../pages/screen-settings.md),
[constraints](../pages/constraints.md), [antigravity](../pages/antigravity.md), [codex](../pages/codex.md).
No telemetry change: `agents.maxRunning` is already reported as a setting change.
