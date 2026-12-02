## [2026-12-02] build | Rerun only the failing test files, one at a time

The gate's flaky rerun ran the whole `Test` check again: about 6 minutes under the same load that
made it fail. Builders kept proving flakes by running only the failing files. The gate now does that
itself.

- `.oide/checks.json`: optional `rerunFiles { command, report }` per check (`ProjectCheckRerunFiles`,
  JSON Schema regenerated). `command` carries `{files}`; `report` is the Vitest JSON or JUnit file the
  check writes, a plain relative path in a git-ignored folder. Part of the accepted hash only when set,
  so existing lists keep their hash.
- `check-report.ts` reads the failing files from the report and admits only existing, plain paths
  inside the worktree (they go into a shell line), at most 10. `ChecksService` deletes the report
  before a gate run, reads it right after the check fails, and reruns each file on its own, one at a
  time, within the check's timeout. All pass: `flaky`. Anything doubtful: the whole-check rerun, as before.
- `ChecksRunCheck.rerunFiles`; Review says "Failed, then its 3 failing files passed on their own" and
  lists them. `checks_run.file_reruns` (count bucket).
- oIDE's own Test check is now `pnpm test:check` (writes `test-results/oide-check-test.json`) with
  `rerunFiles` `pnpm vitest run --maxWorkers=1 {files}`. `.oide/**` needs a person, as expected.

Pages: [verification](../pages/verification.md#rerun-only-the-failing-test-files-rerunfiles),
[testing](../pages/testing.md#load-and-flakes), [telemetry](../pages/telemetry.md).
