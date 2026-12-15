## [2026-12-15] decision | Keep branches current leaves clean merges to the merge queue in Merge-into-main projects

In a Merge-into-main project (branch with no open PR), Keep waiting branches current now only probes: conflicts go to the
agent at once, a clean merge is left to the merge queue, which merges main in and checks the merged tree once when the
branch lands. Before, each landing re-verified every waiting Verified branch, and landing then checked it again.
[ADR 0038 amendment 2026-12-15](../../adr/0038-landing-policy.md#amendment-2026-12-15-keep-branches-current-leaves-clean-merges-to-the-merge-queue);
pages: [git-worktrees](../pages/git-worktrees.md#keep-waiting-branches-current-gitservicekeepcurrent),
[telemetry](../pages/telemetry.md) (`branch_kept_current` outcome `left_for_landing`).
