## [2026-12-23] build | The orchestrator is woken only for events that matter

In one measured session 244 of 326 messages to the orchestrator were event notices and 162 of its replies were
`NOTHING_TO_SAY`; each cost a turn over the whole conversation. `OrchestratorHeardService` now tells at once only what
needs the person or went wrong, and every event of work the orchestrator handed off (`OrchestratorHandedOff`, ids in
`ui_state`). Routine events of other agents are kept and go in one block before the person's next words. The new setting
`orchestrator.announceScope` (What it is told at once) set to `all` brings the old behaviour back.

`agents.send` and `artifacts.startAgent` through `oide_invoke` count as handing off too: they do what `agent_send` and
`artifact_agent_start` do.

Telemetry: the setting's key joins `TELEMETRY_SETTING_KEYS`; `orchestrator_notice` keeps its properties and is now sent
less often. No event for the kept block: it is nothing the person does.

Pages: [orchestrator](../pages/orchestrator.md#told-now-or-kept), [screen-settings](../pages/screen-settings.md),
[telemetry](../pages/telemetry.md).
