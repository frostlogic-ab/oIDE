## [2026-12-08] build | Autopilot readiness: how worktrees get dependencies

The readiness panel's Checks station now says how a fresh worktree gets its dependencies once the checks
are accepted: the project's `.oide/setup`, the lockfile install line read from the main checkout, or none.
None is `missing` ("No setup: checks run in worktrees without dependencies, so they may fail on main for
no reason."), because checks without dependencies fail on main too and hold Autopilot for nothing (the
first sign used to be a false "main fails" hold and a fixer card). `checks.forProject` answers a new
`setup` (`ProjectSetupInfo` in `@oide/protocol`); the panel shows backticked commands in the code font.
Pages: [autopilot](../pages/autopilot.md) › Setup: readiness.
