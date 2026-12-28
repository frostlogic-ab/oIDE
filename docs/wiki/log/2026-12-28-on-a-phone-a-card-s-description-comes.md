## [2026-12-28] build | On a phone a card's description comes before what approves it

The sheet of an open card had its description last, about 1000px down, after Move to Approved. On a phone it now stands right after the
properties; in a wide window nothing changed. `CardPanel.tsx` puts one keyed element in one of two places, so the order in the page is the
order on the screen and a text being typed stays when the phone is turned. After Move to Approved the sheet no longer goes up to Column.
Tests: "On a phone" in `Board.test.tsx`, `phone-board.spec.ts`. No telemetry: only an order changed. Updated
[kanban-boards](../pages/kanban-boards.md#on-a-phone) and [phone](../pages/phone.md).
