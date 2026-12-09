## [2026-12-09] build | Review offers the PR an agent pushed its work to, not Open PR or Merge into main

An agent asked to fix the conflicts of a pull request that was already open checked the PR out, merged main
and pushed to the PR's branch itself. Its own `oide/…` branch had no PR, so Review offered Open pull request
and Merge worktree into main locally, and the project's "Merge into main" landing would have merged the other
PR's whole change into main.

Main now records `summary.pushedTo` (remote, branch, that branch's PR) when the worktree's HEAD is the tip of
another remote branch (`pushedElsewhere` in `@oide/git`, no network; gh names the PR). Review shows View pull
request #n and Archive session with a note; the tile and Focus show View PR #n; the local merge queue, landing
as a pull request and keep-current leave such an agent alone. See [screen-review](../pages/screen-review.md),
Decisions. No telemetry event: the existing landing and review events already cover what happens next.
