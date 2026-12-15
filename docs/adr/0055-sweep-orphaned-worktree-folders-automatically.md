# ADR 0055: Sweep orphaned worktree folders automatically

- Status: accepted
- Date: 2026-12-14
- Departs from: the rule in [git-worktrees](../wiki/pages/git-worktrees.md#leftover-agent-branches-and-worktrees)
  that oIDE never cleans up leftover worktrees by itself (only a person can, in Settings › Projects › Agent branches
  and worktrees). Builds on Settings › Agents › Clean up worktrees (archived agents' worktrees) and the background
  cleanup sweep of "Worktree cleanup never gets lost" (the cleanup tick, every 5 minutes).

## Context
Worktrees that no agent owns any more pile up: folders whose delete half-failed and that git no longer lists,
worktrees of agents whose rows are gone (a purge, a crash between steps), registered worktrees left by older oIDE
versions. Clean up worktrees only handles archived agents it knows about, and the person-driven list in Settings
is only used when someone opens it. On machines that run Autopilot all day nobody does, and each folder can hold
gigabytes of `node_modules`.

## Decision
An automatic pass (`OrphanSweep`, `apps/desktop/src/main/services/orphan-sweep.ts`) deletes orphaned worktree
**folders** without a person. Exactly what may go:

- Only inside oIDE's two worktree roots (`LeftoversService.roots`: `<userData>/worktrees/<projectId>` and the
  sibling `<project>.worktrees`), never the roots themselves. The main checkout, ready worktrees (`WorktreePool`),
  the landing, gate-batch and base-check worktrees (`<userData>/landing-checks`, `gate-batches`, `base-checks`),
  the worktree trash and anything outside the roots are never touched.
- Only when Settings › Agents › Clean up worktrees is not Never.
- Classification is `LeftoversService.list`'s. A row goes when its folder exists and either
  - git does not list it (`registered: false`), or
  - it is a registered worktree with no `blocked` reason (`live-agent`, `open-pr`, `pr-unknown`, `checked-out`,
    `locked`) and `uncommitted === 0` (a count that could not be read keeps it);
  and in both cases no agent on the Wall and no ready worktree owns it, and no archived agent still keeps it (its
  worktree there is not removed yet: waiting for its After 7 days time, kept by Discard, a delete running).
- Extra guards: a folder changed in the last hour is left (a worktree being created looks orphaned for a moment);
  an unregistered folder holding a repository of its own (a `.git` folder) is left; a folder already in the cleanup
  queue is left to it; ownership by a live agent or the pool is checked again right before each delete.
- **Folder only, never a branch**: unmerged commits stay on their `oide/*` branch, listed in Settings for a person.
  Deletes go through `AgentsService.deleteWorktreeFolder(projectPath, path, false)` (`WorktreeManager.remove(force)`;
  the cleanup queue when it fails), then `git worktree prune`.
- Runs per open project on the cleanup tick, at most once an hour per project, under the same per-project lock as a
  person's delete (`LeftoversService.exclusive`). It runs for **untrusted projects too**: deleting a folder runs no
  project code (the classification is the same read-only git and gh calls the Settings list makes).

## Consequences
- Disks stop filling with orphaned worktrees without anyone opening Settings; Settings › Projects › Agent branches
  and worktrees says in one line what oIDE removes on its own.
- A person who keeps their own clean worktree in the sibling `<project>.worktrees` folder will see it go (its branch
  stays). That folder is oIDE's by name; the one-hour age guard and the `.git`-folder guard limit the surprise.
- Each pass that finds a folder costs one `LeftoversService.list` (git per row, two `gh pr list` with a remote); a
  project with nothing in its roots costs one `readdir`.
- Telemetry `worktree_orphans_swept` counts (bucketed) what a pass removed, of which kind, and failures.
