## [2026-12-21] build | Orchestrator plans: plan_update, plans_list and the panel's stepper

A task can take days across many conversations, so the plan the orchestrator proposes is now kept and shown
([orchestrator](../pages/orchestrator.md#plans)):

- Two MCP tools for the orchestrator alone ([mcp-server](../pages/mcp-server.md)): `plan_update` keeps the plan it
  composed (steps with the feature each uses, their state and what they produced); a re-plan replaces the steps and
  keeps the done ones. `plans_list` reads the kept plans back, after checking open steps against `project_status`, so a
  step the person did by hand (a new doc or design, Autopilot on, checks accepted) counts as done.
- Plans live in `<userData>/orchestrator/plans.json`, the newest 20, so they survive restarts.
- The panel shows the active plan as a stepper above the transcript: states, the current step highlighted, steps a
  re-plan changed briefly highlighted, a click opens what a step produced, and a ⋯ menu offers Switch plan and End plan.
  The top bar button's tooltip names the active plan and step.
- The contract gained the planning rule `trackPlan`; the orchestrator feature file names the tools.
- Telemetry: `orchestrator_plan` and `orchestrator_panel` `plan-step` ([telemetry](../pages/telemetry.md)).
