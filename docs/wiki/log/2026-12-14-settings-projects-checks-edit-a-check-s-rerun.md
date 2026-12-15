## [2026-12-14] build | Settings › Projects › Checks: edit a check's rerun of failing test files, flag a slow check without one

`rerunFiles` could only be written by hand in `.oide/checks.json`. The Settings editor kept it on a row it had
loaded, so a row added again had none, with no word. Then every flaky test reran the whole check (about 6 min
for oIDE's Test), under the load that made it fail.

- Each row of the checks editor has a collapsed "Rerun only the failing test files" part with Rerun command
  (must contain `{files}`) and Report file. The rules of `ProjectCheckRerunFiles` check both fields, and each
  field says why it can't be saved. Clearing both removes it. An edit marks the editor dirty. The native
  accept dialog shows the rerun command under its check.
- `checks.forProject` answers `typicalMs`, each check's typical passing duration, from `checks:typical:<projectId>`.
  `FAST_CHECK_MS` (60 s) moved to `@oide/protocol`. A slower check with no `rerunFiles` says "A flaky test
  reruns this whole check (about 5 min)" in Settings and as the readiness panel's Checks hint.
- No new telemetry: `checks_run.file_reruns` already counts these reruns.

Pages: [verification](../pages/verification.md#rerun-only-the-failing-test-files-rerunfiles),
[screen-settings](../pages/screen-settings.md#project-panels), [autopilot](../pages/autopilot.md#setup-readiness).
