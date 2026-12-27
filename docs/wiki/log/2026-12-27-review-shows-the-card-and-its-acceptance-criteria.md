## [2026-12-27] build | Review shows the card and its acceptance criteria

Review's summary column starts with **The card** for work that came from a board card: its title as a link to the
card, and its acceptance criteria as plain text until a verdict judges them; then the reviewer's result for each shows
there and no longer under the verdict. The card-changed note sits right under it, and is said once. A deleted card
keeps its last known title without a link. New command `review.card` (`CardChangeService.cardFor`), so cards a person
started an agent from count too, not only Autopilot's. `CardLink` / `BoardLink` moved out of Focus into
`components/CardLink.tsx`. New event `agent_card_opened { from }`. Pages: [screen-review](../pages/screen-review.md#the-card),
[kanban-boards](../pages/kanban-boards.md#board-changes-reach-the-agent), [screen-focus](../pages/screen-focus.md),
[telemetry](../pages/telemetry.md).
