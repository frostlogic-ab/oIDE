## [2026-12-28] build | And push main never takes effect unasked

"And push main" saved while a project was on Manual or Pull request asked nothing, as it did nothing there. Choosing Merge
into main again later asked nothing either, since the project was confirmed before, so oIDE pushed main without a yes.

- `planLanding` now compares push in effect (Merge into main with push on) before and after the whole change, and asks
  "Also push main in … after each merge?" when it goes from off to on. Declined, nothing of the change is saved
  ([verification](../pages/verification.md#how-work-lands-one-choice-per-project),
  [security](../pages/security.md#local-landing-the-merge-queue)).
- So going from Merge into main with push to another mode and back asks about push again, which it did not before.
- When the mode changes too, the question says so and counts for both settings, so the orchestrator shows no countdown
  before it ([orchestrator](../pages/orchestrator.md#one-question-not-two)).
- A first choice of Merge into main keeps its one question. No new telemetry: `landing_mode_changed` already counts the
  choice.
