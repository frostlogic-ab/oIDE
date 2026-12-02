## [2026-12-02] decision | Keep both sides of add/add merge conflicts

With parallel agents most conflicts with main were two sets of added lines at the same spot (a table row,
an import, a changelog line), and each cost a builder turn through Ask to resolve whose answer was "kept
both sides". Now, when keeping a branch current or local landing merges main in and it conflicts, oIDE
sorts every conflicted hunk with `git merge-file --diff3`: when every hunk's merge-base part is empty
(add/add), each keeps both sides, main's lines first, the merge is committed with the `Oide-Agent`
trailer and the gate runs (checks in full, and a resolution review of the kept hunks; a failing check is a normal round). Any
other conflict changes nothing and Ask to resolve runs as before. Per project, local, on by default
(`agents.landing.keepBoth`). Review shows "Resolved by oIDE: kept both sides in N files" with the hunks;
Usage › Flow lists conflict hotspots over the last 30 days. Telemetry `merge_conflict_auto`.

Pages: [git-worktrees](../pages/git-worktrees.md#keep-both-sides-of-addadd-conflicts-keep-bothts),
[screen-review](../pages/screen-review.md), [screen-usage](../pages/screen-usage.md),
[telemetry](../pages/telemetry.md); ADR 0038 amendment (2026-12-02, conflicts where both sides only added lines).
