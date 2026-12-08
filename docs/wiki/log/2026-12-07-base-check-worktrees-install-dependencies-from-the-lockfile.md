## [2026-12-07] build | Base-check worktrees install dependencies from the lockfile

A base-check worktree got dependencies only from the project's `.oide/setup`, so a JavaScript project with
checks and no setup ran every check on main without `node_modules`: each came back "unknown" (or, in the
worst case, read as main failing and held Autopilot). Now, without a `.oide/setup`, `BaseChecksService`
runs the install line for the base commit's lockfile (`apps/desktop/src/main/services/default-setup.ts`:
pnpm, npm, yarn berry/classic, bun; first match wins, never rewrites the lockfile) exactly as a declared
setup runs, and counts it as one. `"installDependencies": false` in `.oide/config.json` turns it off
(protocol `ProjectConfig`, `EffectiveProjectSettings.installDependencies`). Trusted projects only, as
before. Pages: [verification](../pages/verification.md) › Not caused by this branch,
[storage](../pages/storage.md).
