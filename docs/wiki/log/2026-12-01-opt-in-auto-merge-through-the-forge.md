## [2026-12-01] build | Opt-in auto-merge through the forge

The last click of landing. Per project, on this computer, off by default: Settings › Projects › "Ask the
forge to merge verified pull requests" (`agents.landing.autoMerge[projectId] = { on, method,
withoutRequiredChecks }`; trusted projects; a native confirmation in main the first time it goes on).
oIDE never merges a PR itself: `GhCli.prMerge` only runs `gh pr merge <n> --auto --squash|--merge|--rebase`,
`prAutoMergeOff` runs `--disable-auto`, PR lookups ask for `autoMergeRequest` (an older gh keeps the
other fields), and `branchRules` reads classic protection and rulesets.

`GitService.autoMergePr`, called from the PR watcher's `onPr` after PR auto-fix, asks once per head for a
PR oIDE opened (button or landing), open, not a draft, whose head commit's tree is the verified
fingerprint, with no path that needs a person, when GitHub reports auto-merge off. The guard: the base
branch must require a check or a review (cached an hour per project and base), unless "Merge even
without required checks" is on (confirmed every time). A new head that is not the verified work turns
oIDE's request off; it is asked again once the new head is Verified. gh refusing is one warning toast,
never retried for that head, and the project backs off. The PR badge shows "Auto-merge on"; Review says
"oIDE asked GitHub to merge this when its checks pass" with Turn off (`git.autoMergeOff`); Settings shows
what oIDE found about each base branch (`git.autoMergeGuard`).

ADR [0038](../../adr/0038-landing-policy.md#auto-merge-through-the-forge) extended. Telemetry
`pr_auto_merge { outcome }` and setting key `agents.landing.autoMerge`. Security test
`test/security/auto-merge-local.test.ts`. Pages: [screen-wall](../pages/screen-wall.md),
[screen-review](../pages/screen-review.md), [screen-settings](../pages/screen-settings.md),
[git-worktrees](../pages/git-worktrees.md), [security](../pages/security.md),
[telemetry](../pages/telemetry.md).
