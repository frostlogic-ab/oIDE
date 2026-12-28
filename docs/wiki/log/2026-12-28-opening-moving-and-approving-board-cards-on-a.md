## [2026-12-28] build | Opening, moving and approving board cards on a phone

Card c_cms6kjdnm1. On a phone a tap on a card opened its panel off the screen, a card moved only by dragging (its `···` menu
showed on hover), and most explanations needed a hover.

- An open card and the readiness panel are sheets over the whole screen area; Close and the browser's Back return to the same
  place on the board. `useSheet` now gives the focus back without scrolling, for every sheet, and a sheet's header can hold more
  icon buttons (`sheet.actions`).
- A column nearly fills the screen and snaps into place; a row of names with counts goes to one.
- By touch nothing drags: the `···` menu always shows, a long press opens it too, and a move leaves the board where it is.
  Approving is unchanged (ADR 0037): the person's own move or tap, for the card as shown.
- `ContextMenu` and `Dialog` give the focus back without scrolling by touch, or a pick after a long press would jump to the card
  that had it. A title or property being typed is saved when the card closes, Back included.
- A tap on a chip explains it. Photos over the size limit also work in Safari, which writes no WebP.
- Fixed on the way, with a mouse too: a pick in a card's `···` menu also opened the card.
- No new telemetry: `context_menu_opened` has `via: touch`, and moves and approvals have their events already.
- Pages: [kanban-boards](../pages/kanban-boards.md#on-a-phone), [phone](../pages/phone.md), [screen-artifacts](../pages/screen-artifacts.md).
- Tests: `e2e/phone-board.spec.ts`, "On a phone" in `Board.test.tsx`, a photo case in `cardImages.test.ts`.
