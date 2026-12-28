## [2026-12-28] build | On a phone, a design's On cards strip is one button

The strip over an open design showed up to three card links and "and N more", each 15px high and right under each other, so a finger
easily opened the wrong card and left the design. On a phone (`usePhone`) `DesignCardsStrip` is now one 44px button, "On cards: 2 of 6
done", that opens the dialog On cards, also with one to three cards. A wide window is as it was. The fault is gone from `KNOWN` in
`phone-walkthrough.spec.ts`. Updated [phone](../pages/phone.md) and [kanban-boards](../pages/kanban-boards.md).
