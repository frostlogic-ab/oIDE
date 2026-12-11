## [2026-12-11] build | Pre-warm worktrees: prepared in the background for the cards Autopilot will start

oIDE now makes worktrees ready before an agent needs them: `WorktreePrewarmer` (`services/worktree-prewarm.ts`) decides
when, `WorktreePool.prepare` does it. A trusted project gets up to min(eligible Autopilot cards, free Max running slots,
Keep up to N) ready worktrees, one at a time, while the CPU is under the checks' threshold. A ready worktree whose
dependencies are not those of main's tip is set up again.

- The setup key is now read from git (`setupKeyAt`: the command and the lockfiles' blob ids at a commit), so main's tip
  compares with a worktree without a checkout, and line endings cannot make them differ. Keys stored by the build
  before differ once: those worktrees are refreshed once.
- A setup can be what makes the machine busy, so stopping "at once" alone could loop: a stopped preparation keeps its
  folder, is gone on with later, and waits longer each time.
- The entry is stored as `preparing` before git makes the folder: a quit or a crash never leaves a half-made worktree to
  hand out; the next start deletes it.
- Main can also stop having a lockfile. Then no setup runs, so nothing would take the old dependencies out: ready
  worktrees that have some are deleted, by the pre-warmer and again when an agent takes one.
- Nothing is prepared while Autopilot is paused, nor for a project with nothing to install.

Pages: [git-worktrees](../pages/git-worktrees.md#pre-warming), [autopilot](../pages/autopilot.md),
[screen-settings](../pages/screen-settings.md), [security](../pages/security.md), [telemetry](../pages/telemetry.md).
