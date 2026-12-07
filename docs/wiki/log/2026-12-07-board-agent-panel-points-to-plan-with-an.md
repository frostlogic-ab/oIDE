## [2026-12-07] build | Board Agent panel points to Plan with an agent

People typed whole features ("plan the SSO feature") into a board's Agent panel chat, which gives them a
chat agent without the planning brief, the read-only project access or the rule that cards only go to
the plan column. The board panel's empty state now says what each is for: whole features, fixes and
improvements go to **Plan with an agent…** (a button in the panel opening the same dialog, disabled with
the reason where Plan can't run), small board changes go in the chat, whose placeholder reads "A small
change to this board…". Other kinds keep their hint.

`artifacts.planBoard` takes an optional `source` (`header` or `agent_panel`, default `header`) and
`board_plan_started` carries it, to learn whether the pointer sends people to Plan.

Pages: [kanban-boards](../pages/kanban-boards.md#plan-with-an-agent),
[screen-artifacts](../pages/screen-artifacts.md), [artifacts](../pages/artifacts.md),
[telemetry](../pages/telemetry.md).
