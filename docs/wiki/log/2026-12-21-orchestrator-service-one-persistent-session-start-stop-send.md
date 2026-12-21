## [2026-12-21] build | Orchestrator service: one persistent session, start/stop, send text, no Max running slot

Main's `OrchestratorService` (`apps/desktop/src/main/services/orchestrator.ts`) runs the orchestrator of ADR 0059: one
agent (`kind: 'orchestrator'`) in `<userData>/orchestrator/<agentId>`, on Settings › Orchestrator's CLI, model and
effort (`Settings.orchestrator` is now stored), with no Max running slot. It resumes the same session after a restart,
restarts an exited CLI (bounded, never after a rate limit), holds words sent mid-turn for the next turn (not
`sendOrHold`, which delivers mid-turn and never wakes an idle agent), and pushes status, tool lines (new `activity`
event) and replies. The supervisor gives it no project, oIDE's MCP server only and `orchestratorPrompt`; the renderer
keeps it off the Wall but lists its permission prompts in Needs you. Pages: [orchestrator](../pages/orchestrator.md),
[agent-supervisor](../pages/agent-supervisor.md#the-orchestrator), [telemetry](../pages/telemetry.md).
