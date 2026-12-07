## [2026-12-07] decision | Artifact agents take no Max running slot

A message to a board's or a doc's agent sat at Queued behind Autopilot builders, and an artifact agent
mid-turn held a slot that made the governor hold the next card (`no_slot`). Max running is for builders,
so ADR 0017 §1 is amended: `Supervisor.runningCount` skips `workIn: 'artifact-folder'` agents (protocol
`takesRunningSlot`), `spawn`, a resume and `wake()` start or wake them at once (never `queued`), `pump()`
skips the slot check for one still in the queue, and the governor's "agent queued on the account" line
ignores them. Rate limits apply as before. The artifact agent panel lost its "Queued…" disabled reason;
Settings › Agents › Max running says artifact agents don't count. Pages:
[agent-supervisor.md](../pages/agent-supervisor.md), [autopilot.md](../pages/autopilot.md).
