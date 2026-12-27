## [2026-12-27] build | Checks are suggested straight away in Settings, with Add all

A trusted project with no checks now shows its own typecheck, lint, test and build scripts at once in Settings › Projects ›
Checks, under "oIDE found these in your project", with Add on each and Add all
([suggested checks](../pages/screen-settings.md#suggested-checks)). Adding only fills the editor; Save checks and the native
confirmation are unchanged. With no such script the empty state says so and shows one example. A `checks.json` with errors
keeps the suggestions behind Suggest from scripts, so a broken file is not replaced by accident. New usage event
`checks_suggestion_added` ([telemetry](../pages/telemetry.md)).
