## [2026-12-11] decision | Local landing checks several Verified changes together

ADR 0038 amendment "Batches". With two or more Verified changes waiting, the merge queue builds a chain of merge
commits with git (`merge-tree`, `commit-tree`; no checkout), runs the project's checks once on the last one in a landing
worktree of oIDE's own (`<userData>/landing-checks/<projectId>`, dependencies kept between batches), and lands them all
with one push when they pass. When they fail or give no answer, nothing lands and each goes one at a time, so its own
gate round finds what broke. "Check up to N Verified changes together" sets N per project (default 4, 1 turns it off).
Verified now means, for a batch, that the checks passed on the tree main ends at; the merge commits in between are not
checked one by one. New: `LandingChecksService`, `GitService.stackForBatch` and `landBatch`, `ChecksService.takeSlot`,
telemetry `local_landing_batch`. `check-run.ts` now holds the command runner that the gate, the base comparison and
batches share.
Pages: [verification](../pages/verification.md), [git-worktrees](../pages/git-worktrees.md),
[telemetry](../pages/telemetry.md), [security](../pages/security.md), [screen-settings](../pages/screen-settings.md).
