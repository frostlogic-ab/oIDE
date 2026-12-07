## [2026-12-07] build | CI re-runs jobs on main that no runner picked up

Some macOS jobs on main never got a hosted runner. Runs 47848005369, 47849907061 and 47854112297 each have
one `macos-latest` job (E2E or Unit tests) that GitHub ended after about 15 minutes, `cancelled` with no steps,
with the annotations "The job was not acquired by Runner of type hosted even after multiple attempts" and "Due
to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times". This is GitHub's
capacity, not oIDE's code, and our own demand (two macOS jobs per push to main) is not what decides it, so the
fix is a re-run, not fewer jobs.

`CI ok` now dispatches the new `ci-rerun.yml` with its run id when it fails on main (`actions: write` on that
job only). `tools/ci-rerun/rerun-no-runner.mjs` (plain Node and the runner's `gh`, tested with the recorded jobs
of run 47854112297) waits for the run to end. If every failed job went without a runner, it re-runs the failed
jobs. If another job failed on its own (in all three runs above, E2E on Windows also failed), it re-runs only one
no-runner job and `CI ok`, so the commit gets its macOS result and the real failure stays red without a retry.
At most two automatic re-runs per run. It uses a dispatch rather than `workflow_run`, which the SEC-34 workflow
test forbids. Pull requests are not covered. See [packaging](../pages/packaging.md#ci-and-release-workflows).
