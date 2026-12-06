## [2026-12-06] build | Switch branch from the Source control branch chip

Board card "No way to change branches": Source control showed the main checkout's branch but gave no way to
change it. The branch chip on each project card is now a button that opens **Switch branch** (`BranchDialog.tsx`):
filter, local branches, remote-only branches (checked out as a tracking local branch), agent branches (disabled
when checked out in a worktree), and **Create branch** for a new name. New IPC `git.branches` / `git.switchBranch`
(`@oide/git` `listBranches` / `switchBranch`); main refuses while an agent works in the project folder.
Uncommitted changes come along as in git; a clash changes nothing and names the files. New telemetry event
`branch_switched` (`source`, `carried`). Pages: [screen-source-control](../pages/screen-source-control.md),
[telemetry](../pages/telemetry.md).
