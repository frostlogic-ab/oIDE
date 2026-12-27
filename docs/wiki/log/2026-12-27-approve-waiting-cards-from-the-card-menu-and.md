## [2026-12-27] build | Approve waiting cards from the card menu and the Autopilot line

"3 cards are not approved by a person" had no button, so each card had to be opened to approve it. A queue card without
a valid approval now has **Approve** in its menu, and **Approve 3 cards…** beside the Autopilot line opens a list of
those cards with their text and a checkbox each
([kanban-boards › Approval by a person](../pages/kanban-boards.md#approval-by-a-person)).

ADR 0037 holds: each approval sends the hash of the card as the list showed it, and main refuses one that changed since;
the list names it, unticks it and keeps it. Nothing is ticked at first, because these are cards an agent or a pull put in
the queue and a tick should mean "I read this". No new command, so agents have no new path. `board_card_approved` gains
`via` `menu` and `list`.
