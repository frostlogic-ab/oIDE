## [2026-12-28] build | Usage is readable on a phone

[Usage](../pages/screen-usage.md#on-a-phone) on a phone: charts are drawn for the width they have with labels of 11px that never
touch, a tap on or near a bar puts its numbers in a line under the chart (with arrows, as a day of 30 is 9px wide), By project
and the other lists are one block per row, and what was cut off with a `title` wraps. The screen-reader tables made the page
scroll sideways at phone width (a `<table>` ignores the width of `sr-only`); a box around them hides them now. Checked at 390
and 360px by the new `phone-usage.spec.ts`; at 1280px the pictures before and after are the same. No telemetry: reading a chart
answers no product question.
