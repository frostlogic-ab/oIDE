## [2026-12-07] build | Main CI watch passes over runs that failed only on jobs no runner took

`MainCiWatcher` counted any `failure` run on main as red, so a run whose only failures were jobs GitHub
never gave a runner (no steps, "not acquired by Runner", e.g. a macos-latest job cancelled after ~15
minutes) still added a "main is failing" card and held the auto-merge, though the code was not at fault.
The fixer already declined those runs; the watcher's own card did not.

Now the watcher reads the jobs of each workflow's latest red run (`GhCli.runJobs`) and passes over a run
whose failed jobs all have no steps (`failedOnlyWithoutRunner`), like a cancelled run: the run before it
decides. A startup failure is never passed over; jobs gh cannot read count as red; at most 10 runs a look.
A passed-over run is asked again each look, since `ci-rerun.yml` re-runs its jobs under the same run id.

Pages: [autopilot](../pages/autopilot.md) (Main stays green; Fix main on its own; CI that did not run).
