## [2026-12-29] decision | The orchestrator has a home of its own, so it runs before there is a project

It was filed under the most recently opened project: without one it refused to start, and removing that project deleted its thread.
It now has a reserved row in `projects` that `ProjectsRepo` leaves out of everything (ADR 0059, amendment 2026-12-29), and migration
26 moves the orchestrators of older databases there with their session and thread. `agents_start`, `artifact_agent_start` and
`artifacts_create`, which used the borrowed project, now pick a real one or say that none is open.

Pages: [orchestrator](../pages/orchestrator.md#its-home), [storage](../pages/storage.md), [agent-supervisor](../pages/agent-supervisor.md#the-orchestrator),
[screen-usage](../pages/screen-usage.md).
