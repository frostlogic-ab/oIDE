## [2026-12-02] build | Plan a goal into cards with criteria and blockers

The board header gets **Plan with an agent…**: a goal and optional files or artifacts start the board's
artifact agent in planning mode (`AgentSpec.boardPlan`, `artifacts.planBoard`) with a brief main builds
from the goal and the board (`boardPlanBrief`). It reads the project with read-only tools (`--tools
Read,Grep,Glob,ToolSearch`, `--add-dir` on the project folder) and writes cards into the first column
without a role (Proposed), each with Why, What to build, testable acceptance criteria, Priority, Effort
and Blocked by. Main checks every `board_update` it makes (`checkPlanningOps`, under the board's lock):
only `add_card` into the plan column and `update_card` on its own cards there; moves, the queue, other
people's cards, comments, deletes, columns, properties and new options are refused. It never starts
agents. Queued cards without acceptance criteria now carry a quiet **No criteria** chip ("No criteria:
the reviewer can only guess"), and the readiness Cards station says the same.

Pages: [kanban-boards](../pages/kanban-boards.md#plan-with-an-agent) (Plan with an agent, Acceptance
criteria), [autopilot](../pages/autopilot.md#setup-readiness) (the line's input),
[telemetry](../pages/telemetry.md) (`board_plan_started`, `board_plan_refused`).
