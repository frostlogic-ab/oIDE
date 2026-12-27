## [2026-12-27] build | The orchestrator panel says why it stopped, with Start again

The panel said only "Stopped after an error". Above its text box it now shows the reason and **Start again**, and a plan
limit ("Your plan's limit is reached. It resets at 15:40.") no longer reads as a crash.

- `OrchestratorStatus` has `stopKind` (plan-limit, cli-missing, signed-out, error) and `limitResetAt`, both optional.
- `OrchestratorStopNotice.tsx`: the reason as one cut line of plain text, Show details for the rest, a link to the CLI's
  settings when it is missing or signed out. A typed draft stays.
- Found on the way: a start did nothing for an orchestrator whose CLI was still up after a sign-out or a plan limit. A
  signed-out CLI is now ended and its session resumed in a new process; a plan limit goes on only when the person starts
  it (`start({ byPerson: true })`), never by itself.
- `orchestrator_panel` has the new action `start-again`.

Pages: [orchestrator](../pages/orchestrator.md), [telemetry](../pages/telemetry.md).
