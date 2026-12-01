## [2026-12-01] build | Antigravity: ten fixes from a review of the agy support

A review of the Antigravity support (PR #128) found ten issues. Each is fixed, and the
[antigravity](../pages/antigravity.md), [mcp-server](../pages/mcp-server.md) and
[security](../pages/security.md) pages now describe the new behaviour. A second reviewer then went over the
fixes, and its findings are folded in below.

**Security and permissions.**
- **Secrets in agy's env.** `buildAntigravityLaunch` copied `extraEnv` into agy's env: the MCP handshake secret,
  header values and extension secrets. agy gets its servers over stdin with those values filled in, so every
  command agy ran could read them for nothing. They are no longer passed. A stdio server started through oIDE's
  launcher still needs the handshake secret to authenticate, so it gets that in its own env entry. agy already
  holds that secret as the `oide` server's header, and the server's own secrets never reach agy.
- **Claude Code rules.** Settings › Permissions and `.oide/permissions.json` hold Claude Code rules. A rule such as
  `Bash(rm:*)` silently did not apply to agy's `run_command`. Deny and ask rules now count as their agy equivalent
  (`acp/rules.ts`): an Edit rule covers `edit_file` and `write_file`, and an ask rule keeps a tool out of the
  auto-allowed ones. Rules with no agy equivalent, or with a file path, are listed in a launch warning.

**MCP servers.**
- **Placeholders.** `acpServers` filled placeholders only in args, env and headers, so a `${VAR}` in a url or command
  reached agy literally. Those fields are now filled too. A placeholder with no value stays as written.

**Driver.**
- **Tool names in oIDE's text.** Context chips, artifact messages, review feedback, merge-conflict and CI-failure
  instructions named oIDE's tools the Claude Code way (`mcp__oide__…`). They now take the agent CLI's names
  (`OideToolName`), and the user's own words are left unchanged. A kanban card's goal is written before the CLI is picked, so it
  names the tools without a prefix ("oIDE's board_read tool").
- **Slash commands.** A slash command list agy sent before the session was ready was dropped, and the translator
  never reports the same list twice, so it was lost. It is now kept for `init`.
- **`session/load` replay.** The fallback `session/load` replays the whole history, and each replayed event was
  emitted again, so the transcript showed it twice. Updates are now suppressed only until the load's response
  line. There is no driver test for this: the replayer matches requests by method, and agy 1.5.20 advertises
  resume, so the driver never sends `session/load` to it.

**Main and renderer.**
- **Stale detection.** An older detection that answered last could overwrite a newer one, for example after the
  CLI path changed. It is now dropped, for agy and for the Claude Code CLI.
- **Sign-in state.** After signing in through the dialog, the status bar kept saying "Sign in to Antigravity" until an
  agent started. Check again, and closing the sign-in dialog, now reset an agent's "not signed in" to "unknown".
- **Spawn mode.** The project-default mode effect could set a mode the CLI does not offer, and switching CLIs counted
  the new CLI's start mode as the user's pick. `startModeFor` checks the mode against that CLI's modes, and a
  CLI switch no longer marks the mode as picked.
- **Antigravity's default model.** Picking "Antigravity's default" on a started agent showed "default" while its
  session kept the old model. The supervisor now refuses it once agy has reported a session, and the artifact panel
  no longer offers it then.
