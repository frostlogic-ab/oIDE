## [2026-12-30] build | The file watcher test writes again on Windows

CI on the pull request of release 1.17.0 (#224) was red in two jobs.

- **Unit tests on Windows**: "reports a new file by its absolute path…" in `watcher-process.test.ts` failed in both runs it was part of.
  On Windows `@parcel/watcher` says that a folder is watched a moment too early, and what changes in that moment is never reported.
  The test wrote its file right then, once. It now writes it again until it is reported, and a failure also shows the watcher's error.
  The app stays as it is: [reliability](../pages/reliability.md#the-file-watcher-process) says why. How to reproduce it without
  Windows: [testing](../pages/testing.md#load-and-flakes).
- **Unit tests on macOS**: the job never started. GitHub had no runner for it, as for 13 of the 17 macOS jobs since 2026-12-27. Not
  changed here: jobs of a pull request are re-run by hand ([packaging](../pages/packaging.md#ci-and-release-workflows)).
