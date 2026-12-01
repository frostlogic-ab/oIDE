## [2026-12-01] build | Landing: open the pull request on its own once Verified

The third Autopilot station. With Settings › Agents › "Open pull requests on their own" on
(`agents.landing.openPr: 'verified'`, default `never`, local only), the verification gate calls
`GitService.autoOpenPr` when an agent reaches Verified. In a trusted project, for a branch agent in its
own worktree whose work needs no person and still matches the verified fingerprint, with `gh` and a
remote, oIDE runs the Open PR path itself (or Push to PR when an open PR lacks the work), once per
verified fingerprint (`landing:<agentId>` in `ui_state`). The toast offers View (`notify.url`), the PR
carries `openedBy: 'oide'` (Review and the tile's PR tooltip: "Opened by oIDE after verification"), and
a linked board card gets an oIDE comment with the link. A failure is one warning toast with gh's reason,
never retried for the same fingerprint. Never for failed, needs-person or changed work, never in an
untrusted project, never a rebase or force-push. Without gh or a remote it is silently idle; Settings
says why. `git.prAvailable` takes no project to ask only about gh.

New ADR [0037](../../adr/0037-landing-policy.md) (landing policy; the auto-merge card extends it).
Telemetry `pr_auto_opened { outcome }` and setting key `agents.landing.openPr`. Pages:
[verification](../pages/verification.md), [screen-wall](../pages/screen-wall.md),
[screen-review](../pages/screen-review.md), [screen-settings](../pages/screen-settings.md),
[telemetry](../pages/telemetry.md).
