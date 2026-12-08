## [2026-12-08] decision | Autopilot starts cards that touch different files first

Most conflicts between parallel agents start at dispatch: cards planned together name the same files. Autopilot
now picks, among the eligible cards of the first card's priority, the first whose named files (backticked repo
paths in its body, `cardFiles`) do not touch what running work on the project touches: the named files of cards
with a live agent, plus those agents' changed files (`changedFiles` from `@oide/git`). It never holds the line
(every card overlaps: the first starts), never skips a priority (an overlapping P0 still goes before a clear P1),
treats a card that names no files as clear, and never passes over the fixer of a failing main. No new UI: the
status keeps naming the first card; the debug log says why a card was passed over. Telemetry: `autopilot_start`
gains `reordered` on a start. Pure helpers in `services/card-files.ts`. Pages: [autopilot](../pages/autopilot.md)
(When a card starts › Cards that touch different files first), [telemetry](../pages/telemetry.md).
