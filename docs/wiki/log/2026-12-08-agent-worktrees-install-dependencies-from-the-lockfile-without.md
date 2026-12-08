## [2026-12-08] build | Agent worktrees install dependencies from the lockfile without .oide/setup

A new agent worktree in a trusted project with no `.oide/setup` used to start without `node_modules`,
so its gate checks failed (`TS2688 Cannot find type definition file`) while the base-check worktree
installed from the lockfile. The worktree provider's `runSetup` now lives in
`apps/desktop/src/main/services/agent-setup.ts`: `.oide/setup`, else the lockfile install line from
`default-setup.ts` (respecting `"installDependencies": false`), run through `WorktreeManager.runSetup`
with the same timeout, output streaming and setup-failure path. Reviewers, `project-folder`,
`artifact-folder`, the user's checkout and untrusted projects still run nothing. The supervisor's status
detail now names what runs (`Setup: installing dependencies (pnpm-lock.yaml)`).

Pages: [agent-supervisor](../pages/agent-supervisor.md), [git-worktrees](../pages/git-worktrees.md),
[verification](../pages/verification.md), [security](../pages/security.md).
