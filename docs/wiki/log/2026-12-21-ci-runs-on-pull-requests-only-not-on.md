## [2026-12-21] decision | CI runs on pull requests only, not on a push to main

`.github/workflows/ci.yml` lost its `push: branches: [main]` trigger. Every merge into main started a
full CI run (three-OS unit tests and e2e) that queued up behind the next ones, although the same
change had just passed CI as its pull request. CI now runs on pull requests (opened, new commits,
reopened) and by hand (Actions > CI > Run workflow). A new push to a PR still cancels the PR's older
run and starts a new one (concurrency group per PR number, `cancel-in-progress` for pull requests).

Windows and macOS e2e, which ran on main only, now run only in a manual run; `ci-rerun.yml` still
re-runs no-runner jobs of a manual run on main. CodeQL (its push to main is the baseline for PR
alerts), release-please and the docs deploy keep their push triggers.
See [packaging](../pages/packaging.md#ci-and-release-workflows).
