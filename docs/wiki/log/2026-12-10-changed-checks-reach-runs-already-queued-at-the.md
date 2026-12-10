## [2026-12-10] build | Changed checks reach runs already queued at the gate and working builders

Runs queued at the gate kept the checks list they were queued with, and one edited on main and not accepted
ended the run as refused. Now every read of a project's list is applied to its queued runs: they show the new
list at once, wait with `waiting: 'accept'` until a person accepts it, and then start. A run in progress keeps
its list, and the verdict records the list that ran. Working builders whose prompt lists other checks get an
`oide-notice` (`checks`) after a save or an accept. Telemetry `checks_list_changed`. Pages:
[verification](../pages/verification.md#a-changed-list-reaches-waiting-work),
[agent-supervisor](../pages/agent-supervisor.md), [screen-review](../pages/screen-review.md),
[screen-wall](../pages/screen-wall.md), [telemetry](../pages/telemetry.md).
