## [2026-12-14] build | Sweep orphaned worktree folders automatically

ADR 0055 amends "oIDE never cleans up leftovers by itself": `OrphanSweep` (`services/orphan-sweep.ts`) now
deletes worktree folders in oIDE's two worktree roots that no agent, ready worktree or archived agent still keeps,
with nothing uncommitted, no open or unknown PR and no lock, on the cleanup tick, at most once an hour per project,
never while Clean up worktrees is Never, and for untrusted projects too. Folders only: branches stay. Settings ›
Projects › Agent branches and worktrees says so in one line; new telemetry event `worktree_orphans_swept`.
Pages: [git-worktrees](../pages/git-worktrees.md#the-automatic-orphan-sweep),
[screen-settings](../pages/screen-settings.md#agent-branches-and-worktrees), [telemetry](../pages/telemetry.md).
