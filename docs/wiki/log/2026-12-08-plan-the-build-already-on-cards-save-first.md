## [2026-12-08] build | Plan the build: already on cards, save first, build progress in On cards

From the design usability review. A design's Plan the build… planned the whole design again on a second
run (duplicate cards), ran on unsaved edits (the planner read the last saved version), and On cards
showed no progress.

- **Already on N cards** ([screen-artifacts.md › Plan the build](../pages/screen-artifacts.md#plan-the-build)):
  the dialog says how many cards already link the design and how many are done, defaults to **Plan only
  what's not covered** (main lists those cards in the planner's brief: `artifacts.planBoard { covered:
  'missing' }`, `boardPlanBrief({ covered })`), offers **Plan the whole design again**, or **Open the board**.
- **Save first**: in the open view the button becomes **Save and plan…** (saves, then opens the dialog);
  off with a conflict to settle, and off in the details pane while a draft is kept.
- **Build progress** ([kanban-boards.md › Designs](../pages/kanban-boards.md#designs)):
  `artifacts.designCards` returns each card's `column` and `done`; On cards shows "3 of 7 done" and each
  card's column, and the strip's "and N more" opens every linked card.
- Telemetry ([telemetry.md](../pages/telemetry.md)): `board_plan_started` gains `covered` (none, missing, all).
- Review round 1: New board (no board in the project) saves first too, or is off with the reason;
  `artifacts.designCards` returns `{ cards, total, done }` so counts stay right past 50; `covered` goes
  only while the design is in the context (Start is off if the chip goes with Plan only what's not
  covered); a failed cards read no longer leaves Plan the build opening nothing.
