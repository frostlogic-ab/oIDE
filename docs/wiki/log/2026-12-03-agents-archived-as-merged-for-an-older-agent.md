## [2026-12-03] review | Agents archived as merged for an older agent's PR

An agent was archived as "Merged" 39 seconds after it submitted for review: its worktree and branch
were deleted, no PR had been opened, and its commit never reached the base branch. Its goal started
with a GitHub URL, so its slug (the first 48 characters) was the same as three earlier agents' in that
project. The first of them had opened a PR that was merged, and its branch was then deleted locally.
That freed the name, and `WorktreeManager.create` only checked that no branch of that name existed
locally. The PR watcher's discovery lookup (`gh pr view <branch>`) then returned the old merged PR. The
watcher took it as the new agent's PR and archived the agent with `merged`. A second agent in the same
project had already been lost the same way the day before.

Fixes:
- A merged or closed PR found only by branch name must hold the agent's branch (`prHoldsBranch`,
  `@oide/git`), or it is ignored. Landing no longer skips an agent because of such a PR
  ([screen-wall](../pages/screen-wall.md)).
- New worktrees never reuse a branch name an earlier agent of the project had
  (`store.agents.usedBranches` → `avoidBranches`, [git-worktrees](../pages/git-worktrees.md)).

The lost commits were still in the repository's object database as unreachable commits (until
`git gc`); `git fsck --unreachable --no-reflogs` finds them.
