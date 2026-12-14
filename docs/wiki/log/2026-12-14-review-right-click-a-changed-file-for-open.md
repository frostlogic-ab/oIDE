## [2026-12-14] build | Review: right-click a changed file for Open in Files, Copy path and Mark as viewed

The Review screen's changed-file list gets a right-click menu (also the Menu key / Shift+F10), built on the
shared `useContextMenu` hook: Open in Files (the agent's worktree copy, disabled with the reason for a deleted
file or a gone worktree), Copy relative path, Copy full path, Reveal in folder (`shell.revealPath`), then Mark as
viewed / Mark as not viewed (the same `review.setViewed` state as the Viewed checkbox). The Files tree's
`copyText` and `revealLabel` are exported for it. New `context_menu_opened` surface `review_file`.
Pages: [screen-review](../pages/screen-review.md), [telemetry](../pages/telemetry.md).
