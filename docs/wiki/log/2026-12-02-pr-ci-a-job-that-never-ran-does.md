## [2026-12-02] build | PR CI: a job that never ran does not wake the builder

On PR #161 a macOS job failed with "not acquired by Runner" and no log, and on PR #154 a macOS job was
cancelled only because Windows failed; each time the PR watcher woke the builder for nothing about the code.
The PR watcher now sorts each failed check before anyone is woken (`GitService.sortCi`, `GhCli.ciNotRun`,
`sortCiFailures`): from the GitHub Actions jobs behind it (`gh run view --json jobs`), a job with no steps
(no runner) or one cancelled while another check failed is infrastructure (`summary.pr.checks.notRun`);
everything else is code. Only infrastructure: no agent turn, one oIDE comment on the PR per head (`gh pr
comment`), a warning toast, and the tile's CI badge reads "did not run". Any code failure: the builder is
woken as before, listing only the code failures. Nothing is rerun. Telemetry: `pr_autofix { outcome:
not_run }`. Pages: [autopilot](../pages/autopilot.md#ci-that-did-not-run-no-runner-knock-on-cancels),
[verification](../pages/verification.md) (landing), [screen-wall](../pages/screen-wall.md),
[telemetry](../pages/telemetry.md).
