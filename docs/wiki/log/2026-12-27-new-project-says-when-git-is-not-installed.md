## [2026-12-27] build | New project says when git is not installed

`isRepo` was false for every failure, a missing git included, so on a computer without git every folder was "not a
repository" and the dialog offered an Initialize that could not work. It now throws `GitNotFoundError` (also for macOS's
placeholder `/usr/bin/git`), main answers `git_missing` from open, initialize, create and clone, and the dialog says so
with a download link and Try again. A git installed while oIDE runs is found without a restart: main looks where the
installers put it and adds that folder to its PATH. Telemetry: `project_add_failed` reason `git_missing`. Pages:
[new-project](../pages/new-project.md), [git-worktrees](../pages/git-worktrees.md), [security](../pages/security.md),
[telemetry](../pages/telemetry.md).
