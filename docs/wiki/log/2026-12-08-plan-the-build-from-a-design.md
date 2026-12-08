## [2026-12-08] build | Plan the build from a design

Once a design is right, turning it into work meant opening a board, starting Plan with an agent, adding
the design as context and writing a goal by hand. Now a design hands itself to the factory in one step,
and the cards it produces stay linked to it.

- **Plan the build…** (`screens/Artifacts/PlanBuild.tsx`) in a design's open view header, its More actions
  and the details pane opens the board's Plan with an agent dialog on a board of the design's project (a
  Board select when there are several), with the design as an Artifact context chip and the goal "Build
  the design <title> in this project: split it into cards a builder can finish, each linking the
  design." Disabled with the reason when the design has no project or the project has no board; then
  **New board** creates "Backlog" in the project and opens the dialog on it.
- `PlanDialog` takes `initialGoal`, `initialContext` and a `boardField` slot.
- `boardPlanBrief` takes `designs` (main passes the design artifacts among the context chips): one line
  under the goal says to set `designs` on every card that builds part of them. Without a design, nothing.
- Telemetry: `BoardPlanSource` gains `design` (`board_plan_started { source }`).
- The browser dev mock's planner links the context's designs on the cards it adds, as the brief asks.

Pages: [screen-artifacts](../pages/screen-artifacts.md) (Plan the build), [kanban-boards](../pages/kanban-boards.md)
(Plan with an agent), [telemetry](../pages/telemetry.md).
