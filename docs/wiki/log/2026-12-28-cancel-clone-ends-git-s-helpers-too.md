## [2026-12-28] build | Cancel clone ends git's helpers too

Cancel clone did nothing visible on Linux and macOS while the git server did not answer: the abort ended `git clone` only, and its
`git-remote-http` kept the pipes open until the connection ended. `Git.stream()` now starts git as the leader of its own process group
there, signals the whole group (SIGTERM, SIGKILL after 3 s) and waits at most 1 s for pipes once git has ended. Windows still uses
taskkill. `runShellCommand` shares the two kill helpers. `clone.test.ts` clones from a server that never answers; `phone-dialogs.spec.ts`
no longer drops the connection after Cancel. No telemetry change: a cancelled clone sends nothing. Updated
[git-worktrees](../pages/git-worktrees.md), [new-project](../pages/new-project.md) and [phone](../pages/phone.md).
