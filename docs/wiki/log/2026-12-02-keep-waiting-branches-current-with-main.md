## [2026-12-02] build | Keep waiting branches current with main

Every merge made the other waiting branches stale, and agents merged `main` into their branch by hand
two or three times before they could land. New setting Settings › Agents › Keep waiting branches current
with main (`agents.landing.keepCurrent`, off by default, local). After each background fetch round and
after a local Merge, every idle branch agent (Ready for review, Verified, PR open; never working, paused
or in an untrusted project; nothing uncommitted) whose branch is behind what it lands on (`origin/<base>`
for a PR branch, else the local `<base>`) gets it merged into its worktree when `git merge-tree` says the
merge is clean: `git merge --no-ff`, never a rebase or push. Re-verify on its own then runs the checks and
keeps the reviewer's pass; a PR branch is pushed only once Verified again. A conflict merges nothing: the
tile says "Conflicts with main" and Review offers Ask to resolve; with the gate on, the gate sends the
conflicts as a gated round (`fixing: 'conflicts'`) within `maxRounds`. Telemetry `branch_kept_current`.

Pages: [git-worktrees](../pages/git-worktrees.md#keep-waiting-branches-current-gitservicekeepcurrent),
[verification](../pages/verification.md#re-verify-on-its-own-when-verified-work-changes),
[telemetry](../pages/telemetry.md); ADR 0038 amendment (2026-12-02).
