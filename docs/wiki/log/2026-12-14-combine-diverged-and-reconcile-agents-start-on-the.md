## [2026-12-14] build | Combine diverged and Reconcile agents start on the default account for new agents

`git.resolveDiverged` and `git.reconcile` (`apps/desktop/src/main/handlers/git.ts`) spawned with only `mode` and
`strategy`, so they always ran on the CLI's own account. They now set `accountId` to the "Default for new agents"
account (`spawnDefaultAccount`) when it is an extra account that still exists, and none when the default strategy's
lead is a custom model (no Claude plan), as Spawn does. Covered by `handlers/git.test.ts`. Page touched:
[claude-accounts](../pages/claude-accounts.md).
