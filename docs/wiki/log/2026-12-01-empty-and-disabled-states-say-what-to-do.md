## [2026-12-01] build | Empty and disabled states say what to do next

Gaps in setup (an untrusted project, no queue column, no declared checks, the gate off) now say why
and offer the one action that fixes them, instead of showing an empty area or a greyed-out control.

- Board header: the Autopilot switch stays focusable (`aria-disabled`) when it can't go on and says
  why in a tooltip, with **Trust this project…** or **Set a Queue column…** beside it. With nothing
  eligible, the state line names the reason with a count (not approved, blocked, already has an
  agent); main's `AutopilotBoardStatus` gained `blocked` and `busy` counts
  ([autopilot](../pages/autopilot.md)).
- Board: the empty queue column says "Move a card here to approve it for an agent."; Blocked by says
  "Pick cards this one waits for."; a backlog card shows Approve disabled with "Move this card to
  <Queue> to approve it for an agent." ([kanban-boards](../pages/kanban-boards.md)).
- Review: no declared checks shows "Declare your check commands and oIDE runs them on every submit."
  with **Declare checks…**; Verification says why the gate does not apply instead of hiding
  ([screen-review](../pages/screen-review.md)).
- Settings › Agents › Verify work before review: a note when no open project is trusted
  ([screen-settings](../pages/screen-settings.md)).
- Kit: `EmptyState size="compact"` for side panels ([design-system](../pages/design-system.md)).

No telemetry change: the hold reasons are already in `autopilot_start`.
