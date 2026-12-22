## [2026-12-21] decision | Orchestrator: Bypass all permissions, main side

The person can let the orchestrator skip its approvals: `orchestrator.bypassApprovals`, off by default
([ADR 0063](../../adr/0063-the-orchestrator-can-skip-its-approvals-when-the.md), amending ADR 0059 decision 8). oIDE skips
its countdowns and allows its own prompts, except its questions and protected-path edits; its CLI never runs in Bypass.
The orchestrator cannot change the setting itself. A change applies live and restarts its CLI on its session once idle.
`Supervisor.setMode` now also refuses Bypass for the orchestrator, which nothing checked before. The switch in Settings is a
separate card.

Pages: [orchestrator](../pages/orchestrator.md#bypass-all-permissions), [security](../pages/security.md#bypass-mode),
[telemetry](../pages/telemetry.md), [agent-supervisor](../pages/agent-supervisor.md).
