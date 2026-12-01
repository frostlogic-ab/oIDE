## [2026-12-01] build | Antigravity: ten fixes from a review of the agy support

A review of the Antigravity support (PR #128) found ten issues. Each is fixed, and the
[antigravity](../pages/antigravity.md) page now describes the new behaviour.

**Security and permissions.**
- **Secrets in agy's env.** `buildAntigravityLaunch` copied `extraEnv` into agy's env: the MCP handshake secret,
  header values and extension secrets. agy gets them already filled into its servers over stdin, so every command
  agy ran could read them for nothing. They are no longer passed.
- **Claude Code deny rules.** Settings › Permissions and `.oide/permissions.json` hold Claude Code rules. A rule
  such as `Bash(rm:*)` silently did not apply to agy's `run_command`. Deny rules now count as their agy
  equivalent (`claudeRuleForAgy`). Allow rules are unchanged.

**MCP servers.**
- **Placeholders.** `acpServers` filled placeholders only in args, env and headers. A `${VAR}` in a url or command
  reached agy as literal text. Every field the Claude Code CLI expands is now filled.

**Driver.**
- **Tool names in messages.** oIDE's messages (context chips, artifact messages, review feedback) named tools the
  Claude Code way (`mcp__oide__…`). `toAcpPrompt` now gives agy its own names (`mcp_oide_…`).
- **Slash commands.** A slash command list agy sent before the session was ready was dropped, and the translator
  never reports the same list twice, so it was lost. It is now kept for `init`.
- **`session/load` replay.** The fallback `session/load` replays the whole history, and each replayed event was
  emitted again, so the transcript showed it twice. Updates before the session is ready are now read but not
  emitted.

**Main and renderer.**
- **Stale detection.** An older `agy models` detection that answered last could overwrite a newer one (for example,
  after the CLI path changed). It is now dropped.
- **Sign-in state.** After signing in through the dialog, Check again kept showing "not signed in" until an agent
  started. A detection that lists models now counts as signed in.
- **Spawn mode.** The project-default mode effect could set a mode the CLI does not offer. `startModeFor` checks it
  against that CLI's modes.
- **Antigravity's default model.** Picking "Antigravity's default" on a running agent showed "default" while its
  session kept the old model. The supervisor now refuses it once agy has reported a session, and the artifact
  panel no longer offers it for a running agent.
