## [2026-12-27] build | Finished work on the Line says what blocks its merge

The Line's last column was called Ready to merge and gave every row the same blue check, also work whose CI fails, that
conflicts, or that nothing had checked.

- The column, Focus's list group and the step in Focus's header are called **Finished** ("Not merged yet").
- Only Verified work with nothing in its way keeps the blue check. New marks, each with its own shape, words and chip on the river:
  CI fails, conflicts, being fixed, needs your review, not checked ([screen-wall](../pages/screen-wall.md#the-line)).
- The line offers no merge of work with a known conflict (`summaryBlock`), and a pull request with a failed check does not land
  on its own, also while other checks still run (`landsByPr`).
- Focus's card for finished work has the same words as the row ([screen-focus](../pages/screen-focus.md)).
- Telemetry: `wall_line_chip_pinned` takes `ci`, `conflicts`, `fixing`, `person` and `unverified` ([telemetry](../pages/telemetry.md)).
