## [2026-11-28] build | Rebase or merge a diverged main from oIDE

When the main checkout had unpushed commits and origin had moved on ("1 behind origin · 1 to push"),
Pull ran `git pull --ff-only` and only toasted git's "Not possible to fast-forward" (buried under
`hint:` lines), with no way forward inside oIDE. Now Pull on a diverged branch (Source control and the
Projects sidebar) opens a dialog: rebase the local commits on top (recommended) or merge, and push when
done. A conflict aborts and changes nothing; the dialog lists the files and can hand them to an agent
that combines both sides on its own worktree. New IPC `git.pullDiverged` and `git.resolveDiverged`,
`@oide/git` `pullDiverged()`, telemetry `diverged_pulled` and `diverged_sent_to_agent`. `GitError`
messages drop `hint:` lines.

Pages: [screen-source-control](../pages/screen-source-control.md),
[git-worktrees](../pages/git-worktrees.md), [screen-wall](../pages/screen-wall.md),
[telemetry](../pages/telemetry.md).
