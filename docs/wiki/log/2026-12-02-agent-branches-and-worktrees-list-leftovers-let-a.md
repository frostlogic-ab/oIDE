## [2026-12-02] build | Agent branches and worktrees: list leftovers, let a person clean up

Settings › Projects gets **Agent branches and worktrees** per project: every local `oide/*` branch and
every folder in oIDE's worktree folders, with its agent (on the Wall, archived, or none), last commit,
merged state (ancestry, or a squash-merged PR whose head is the tip) and folder size. A person deletes
rows one by one or in bulk (Delete merged branches, Remove orphan folders). Unmerged branches open a
confirmation naming the commits that will be lost; live agents, open PRs (and pushed branches whose PR
state gh could not give) offer no delete, and main checks each item again (`git.leftoverRemove`
re-reads the list and needs the exact tip sha for an unmerged branch). Never automatic.

New: `packages/git/src/leftovers.ts`, `GhCli.prList`, `LeftoversService`
(`apps/desktop/src/main/services/leftovers.ts`), IPC `git.leftovers` / `git.leftoverSize` /
`git.leftoverRemove`, `agents.archivedCheckouts` in the store, telemetry `leftovers_cleaned`. The
startup notice about orphaned worktrees now points to Settings.

Pages: [git-worktrees](../pages/git-worktrees.md#leftover-agent-branches-and-worktrees),
[screen-settings](../pages/screen-settings.md#agent-branches-and-worktrees), [telemetry](../pages/telemetry.md).
