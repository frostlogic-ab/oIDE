## [2026-12-01] build | GitHub issues as a source of board cards

Boards get sources: GitHub issues with a label become cards, read through the user's own `gh` (no token,
no GitHub API call from oIDE). `set_sources` is the user's alone (refused from agents, dropped from boards
agents create). `IssueSyncService` (`services/issue-sync.ts`) runs after each background fetch and on Sync
now, at most every 2 minutes per board, trusted projects only, never offline, backing off on gh errors. New
issues become cards in Proposed (never the queue) linked by an **Issue** url property; a changed issue gets
one oIDE comment per change and Refresh from issue replaces the body on a click; a closed issue gets one
comment. A pull request for an agent started from an imported card ends with `Closes #<n>` when the issue
is in the PR's repository, and only for the card oIDE made for it (bound by card id), so an agent editing
an Issue link cannot choose what a PR closes. Telemetry: `issues_synced`. Pages: [kanban-boards](../pages/kanban-boards.md#sources-github-issues),
[screen-artifacts](../pages/screen-artifacts.md), [git-worktrees](../pages/git-worktrees.md),
[security](../pages/security.md), [telemetry](../pages/telemetry.md).
