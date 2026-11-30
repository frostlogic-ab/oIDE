## [2026-11-30] build | ExitPlanMode prompt approves the plan and starts implementation

An agent in plan mode that finished its plan showed a generic prompt: "This agent wants to use
ExitPlanMode / Use ExitPlanMode" with Allow once, **Always in &lt;project&gt;** and Deny. Allowing that
tool is really approving the plan, and "Always" would have approved every future plan unseen.

Now the prompt is a plan approval ([screen-focus](../pages/screen-focus.md)): it shows the whole plan
and offers **Start, edit automatically** (Y), **Start, ask before edits** and **Keep planning** (D).
The answer carries `implementIn`; the supervisor switches the CLI to that mode once the
`ExitPlanMode` call has run ([agent-supervisor](../pages/agent-supervisor.md)). Keep planning denies
with a message that tells the agent to stay in plan mode and wait for feedback. `ExitPlanMode` never
gets an "Always" rule. On the Wall the tile names the plan's first line and only offers Keep planning
and Open, like an agent start ([screen-wall](../pages/screen-wall.md)). `permission_answered` gains
`implement_in` ([telemetry](../pages/telemetry.md)). The fake CLI has a `plan-approval` scenario.
