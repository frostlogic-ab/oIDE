## [2026-12-22] build | An agent waits on a job while its background command runs

"Set up SpannerCG with local Spanner" ended its turn while a publish it started ran on, and oIDE took that for the end
of its work. New status `waiting-on-job` ("Waiting on a job", [ADR 0064](../../adr/0064-a-turn-that-asked-nothing-ends-as-turn.md),
amendment): a turn end that would be `turn-ended`, while the CLI's task list or `BackgroundCommandTracker` still has a
live command. No running slot, not in Needs you, no notification. The `turn-ended` that follows is told to the person
and the orchestrator only when it lasts 5 seconds (`JobEndHold`), because the CLI usually wakes the agent at once. Autopilot
counts it as building, and as waiting for a person after an hour. Pages: [agent supervisor](../pages/agent-supervisor.md),
[orchestrator](../pages/orchestrator.md), [Autopilot](../pages/autopilot.md), [Wall](../pages/screen-wall.md),
[desktop shell](../pages/desktop-shell.md), [Files](../pages/screen-files.md), [Source control](../pages/screen-source-control.md),
[subagents](../pages/subagents.md).
