## [2026-12-23] build | A status with three buttons keeps its text readable

Settings › Extensions: a status's text and buttons shared one row, so three buttons left the text about 190 px. The text now
asks for 60% of the width (at least 280 px where there is room); buttons that do not fit beside it go together to a row
below, and wrap there. One short button still sits beside the text.

Marketplace: the detail pane's main button no longer shrinks when the pane scrolls. `e2e/spannercg.spec.ts` measures both.
No telemetry change: layout only.

Pages: [extensions](../pages/extensions.md).
