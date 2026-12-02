## [2026-12-01] build | Max running changes apply to the queue at once

Raising Settings › Agents › Max running did nothing until a running agent finished: the supervisor's
`pump()` only ran on agent events. `Supervisor.limitsChanged()` now pumps the queue, and
`AgentsService` calls it whenever a settings change moves `agents.maxRunning`, so queued agents start
up to the new limit at once. Lowering the limit stops no running agent; it only holds back new starts.
Covered by a supervisor test and a main-services integration test through `settings.update`.
See [agent-supervisor](../pages/agent-supervisor.md).
