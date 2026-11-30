# ADR 0028: Use the login shell's PATH, and look for `claude` in its installers' folders

- Status: accepted
- Date: 2026-11-30
- Departs from: the build brief's constraints table, where oIDE "finds the binary on PATH or at a
  user-set path" (PATH being whatever the app inherited)

## Context
On macOS, an app opened from the Dock, Finder or Spotlight starts with launchd's PATH
(`/usr/bin:/bin:/usr/sbin:/sbin`), not the PATH the user's shell builds in `~/.zprofile` and
`~/.zshrc`. Linux desktop launchers miss what `~/.bashrc` adds, such as nvm. One user had to type the
full path to `claude` (`~/.local/bin`, where the native installer puts it). Pull request features
reported `gh` (`/opt/homebrew/bin`) as missing, so git looked broken, although a terminal ran
everything. Agents inherit oIDE's PATH, so they hit `command not found: pnpm`. The browser-preview
MCP server (`node …/mcp.js`) did not start because nvm's `node` was missing.

## Decision
- Packaged macOS and Linux builds ask the user's login shell for its PATH at startup
  (`apps/desktop/src/main/shell-path.ts`). The command is `$SHELL -l -i -c` (csh/tcsh: `-ic` with a
  `-` in front of `argv[0]`). The shell runs `printenv PATH` between random markers, written so that
  aliases and functions cannot answer instead. It runs detached, from the home folder, with stdin
  closed and a 5 s timeout, after which its process group is killed. Only PATH is read; no other
  variable comes from the shell. Relative and empty entries are dropped (SEC-01).
- When the shell's PATH has folders the inherited one lacks, `process.env.PATH` becomes the shell's
  PATH followed by the inherited entries it lacks. Otherwise PATH stays as inherited, so an oIDE
  started from a terminal keeps that terminal's order. This happens before any service resolves a
  program or restores an agent.
- The answer is saved in userData (`shell-path.json`, keyed by the shell). The first start waits for
  the shell, at most 5 s. Later starts wait at most 1.5 s from the shell's start, then use the saved
  PATH (also when the shell fails this time), so slow startup files do not hold startup up. A later
  fresh answer replaces the saved PATH for the rest of the session, and the CLI is detected again if
  it was not found.
- `detectCli` tries the installers' folders after PATH: `~/.local/bin`, `~/.claude/local`,
  `/opt/homebrew/bin` and `/usr/local/bin`, and `%USERPROFILE%\.local\bin\claude.exe` on Windows,
  whose native installer does not edit PATH. The user's own, unmodified CLI is still the one that
  runs; this only finds it.
- Windows, dev and e2e do not ask the shell (`OIDE_SHELL_PATH=1`/`0` forces it). Settings ›
  Diagnostics shows a Shell PATH row. `app_started` reports `shell_path` (an enum), `shell_path_saved` and
  `cli_path_set`, never the PATH.

## Consequences
- Tools on the user's shell PATH work in oIDE, its agents, extension MCP servers and language
  servers, as in a terminal window.
- oIDE runs the user's login and interactive startup files once per start, as its terminals already
  do. They run outside any terminal and are told so by `OIDE_RESOLVING_ENVIRONMENT=1`, which they can
  check to skip slow or interactive work. Accepted side effects, as in other editors that do this:
  - macOS may show a privacy prompt for oIDE if the startup files touch Documents, Desktop or
    iCloud folders.
  - On Linux, `ssh-add` or `gpg` in the startup files may open a password dialog.
  - Jobs the startup files start in the background are left to finish, as in a terminal window that
    stays open.
- When the shell is slower than 1.5 s, programs resolved during startup (restored agents, `gh`, the
  Node for the secrets launcher) use the PATH saved at the last start until the next start. If a
  tool moved in between (a new nvm version, say), it can be missing for that session.
- Shells other than sh, bash, zsh, dash, ksh, fish, csh and tcsh (nushell, xonsh, PowerShell) may not
  answer. Then PATH stays as inherited, Diagnostics warns, and `claude` is still found in its
  installers' folders.
