## [2026-12-14] decision | Autopilot pace: allow the next start once the last one is running

Autopilot's one-start-a-minute pace now ends 10 s after the account's last Autopilot agent reached `running`
(`AUTOPILOT_PACE_RUNNING_MS`), when that comes before the minute: several free slots fill in about the time their
setups take instead of a minute each. The full minute stays after a failed spawn, while the agent is `queued` or
`starting`, when it ended in `error`, and after a restart (the agent is remembered in memory only). Pages:
[autopilot](../pages/autopilot.md#the-pace); ADR 0039 amendment 2026-12-15. No new telemetry.
