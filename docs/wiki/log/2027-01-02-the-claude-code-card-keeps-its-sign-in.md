## [2027-01-02] build | The Claude Code card keeps its sign-in state after a restart

After a restart the Claude Code card (Settings › Claude Code and setup's Agents step) said "sign-in not checked" while the
default account below it said "Signed in". Both are one sign-in, but `CliService` kept it only in memory. It now starts from the
value `AccountsService` stores for the default account (`storedSignIn`, `ui_state` `accounts:usage`); there is no second stored value.

A stored "not signed in" counts too, so Spawn starts nothing after a restart either, as Autopilot already did. Check again and
Sign in set it back to unknown in both services. An extra account's value never counts.

The dev mock has one value for the CLI and its default account, so `?clis=unchecked`, `signed-out` and `missing` show the same in both.

Tests: `cli.test.ts`, `sign-in.test.ts`, `mock.test.ts`. Pages: [claude-accounts](../pages/claude-accounts.md),
[screen-spawn](../pages/screen-spawn.md).
