## [2026-12-11] build | Base checks and the gate read only the test runner's failure report

`check-failures.ts` gains `failureOutput`: when Vitest printed its failure report (`Failed Tests N`,
`Failed Suites N`, `Unhandled Errors`, `Source Errors` banners) or Jest its "Summary of all failing tests",
code failures and load symptoms are looked for from there to the end only. `hasCodeFailure`,
`hasLoadSymptom` (the gate's `classifyFailure`), `baseAnswer` and the fixer card's `failingExcerpt` all use
it. Before, a passing test that printed `TypeError: boom` turned every failed base run of 45eb72e into "main
fails", even one whose only failure was a test timeout, and the card's excerpt started at that line instead
of the failing test. Output without such a report (lint, typecheck) is read whole, as before. Checked
against a real Vitest 5 run. Pages: [verification](../pages/verification.md),
[autopilot](../pages/autopilot.md), [testing](../pages/testing.md).
