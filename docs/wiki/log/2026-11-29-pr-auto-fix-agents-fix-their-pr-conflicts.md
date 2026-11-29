## [2026-11-29] build | PR auto-fix: agents fix their PR conflicts and failing CI on their own

Users kept typing "Fix conflicts" or "Fix CI" when an agent's pull request hit either snag. Now the PR
watcher hands the problem to the agent itself: the `gh pr view` lookup also reads `mergeable`, the
head commit, the base branch and the failed checks' names and links, and `GitService.autoFixPr` sends
an idle agent an oIDE-written `merge-conflicts` (with `pr`) or new `ci-failure` message. A stopped
agent is resumed under Max running. When the agent submits for review, oIDE pushes the fix to the PR
(Push to PR). Each problem is sent once per PR head commit, and at most 3 times in a row per kind. After
that oIDE gives the PR back to the user, so a fix that keeps failing never loops or uses up plan limits.
Settings › Agents › "Fix pull requests on their own" (`agents.autoFixPrs`, both on by default). The tile
badges read "Fixing CI" and "Fixing PR conflicts". Telemetry: `pr_autofix` (kind, outcome, attempt
bucket). Pages: [screen-wall](../pages/screen-wall.md) (PR auto-fix),
[screen-settings](../pages/screen-settings.md), [telemetry](../pages/telemetry.md).
