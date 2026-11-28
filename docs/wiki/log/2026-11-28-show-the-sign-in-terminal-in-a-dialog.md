## [2026-11-28] build | Show the sign-in terminal in a dialog

"Sign in" (Settings › Claude Code, an account row, the status bar) said "A terminal running claude
opened", but main started the pty with no view, so no terminal ever appeared. Sign-in now opens a
dialog in the app frame (`SignInDialog.tsx`) whose xterm starts `claude` through
`accounts.openSignIn` / `cli.openSignIn` (which now take the xterm's size), as Files › Run does for
scripts. One sign-in terminal at a time; closing the dialog kills it and re-checks the CLI. Esc and
Tab stay in the terminal. No new telemetry event. Pages: [claude-accounts](../pages/claude-accounts.md),
[desktop-shell](../pages/desktop-shell.md).
