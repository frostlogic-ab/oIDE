## [2026-12-27] build | A new orchestrator model or CLI takes effect

Settings › Orchestrator › CLI, Model and Effort were read only for a new orchestrator agent, so a change did nothing, also
after a restart of oIDE.

- **Model, effort**: `OrchestratorService.settingsChanged` and `start` give them to the agent it has (`supervisor.setModel`).
  The supervisor starts the orchestrator again at once instead of only ending its process, so the service sees no crash.
- **CLI**, or a model its session cannot switch to: a new agent takes over once the turn ended, with the handover note. The
  words that wait go out after its hello, so a CLI that cannot start loses none
  ([Another model, effort or CLI](../pages/orchestrator.md#another-model-effort-or-cli)).
- The stored spec follows every `model-changed` event, whoever changed the model
  ([agent-supervisor](../pages/agent-supervisor.md)).
- The hints say when each applies, and that only Claude Code takes the effort ([screen-settings](../pages/screen-settings.md)).
- Telemetry: `orchestrator_agent_changed` ([telemetry](../pages/telemetry.md)).
