## [2026-12-28] build | A board's header, status rows and settings on a phone

At 360px a board's gear and ⋯ lay outside the window, and the reason nothing starts and its fix were cut off in a line of 32px.
On a phone the header now has Back, the title, search over the whole row, and More with the rest; Autopilot, the landing hold and
the issue sync are rows with their text in full and their buttons. In Columns and properties a name has its own line, and Plan with
an agent keeps the goal and Start planning in view above the keyboard. A wide window is as it was. The rules are in
[kanban-boards](../pages/kanban-boards.md#on-a-phone); `apps/desktop/e2e/phone-board-header.spec.ts` checks them by finger.

`board-header.spec.ts` waits for a tooltip on hover, so it fails on a server without a mouse, on main too; with Chromium told
that there is one (`--blink-settings=primaryHoverType=2,availableHoverTypes=2`) it passes unchanged.
