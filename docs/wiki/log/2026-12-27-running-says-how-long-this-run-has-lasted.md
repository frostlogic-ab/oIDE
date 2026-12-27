## [2026-12-27] build | Running says how long this run has lasted

"Running · 14m" on a tile counted from the agent's creation, so an agent resumed a minute ago read as running for a day.
It now counts from `AgentSummary.runningSince`, which the reducer sets each time the status becomes `running` from any
other and removes when it stops being `running`. An answered permission request starts the time again, allowed or
denied: until then the agent stood still. The Line's tooltip and Focus's header show the same time (running rows had
none). A summary stored without the field says "Running" with no time, and "Starting" has none. No new telemetry event:
nothing new can be done, and the run times Autopilot measures come from its own records.
Pages: [Wall](../pages/screen-wall.md), [agent supervisor](../pages/agent-supervisor.md).
