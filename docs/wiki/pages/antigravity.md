# Antigravity agents (agy over ACP)

oIDE runs Antigravity agents with the user's own `agy`, Google's Antigravity CLI, driven over the Agent
Client Protocol. The decision is [ADR 0029](../../adr/0029-agent-cli-providers-and-antigravity-over-acp.md).
Every shape on this page was recorded from agy 1.5.20 on 2026-11-30 (`tools/agy-fixtures`).

Related pages:
- The Claude Code side: [cli-integration](cli-integration.md)
- Queueing and permissions: [agent-supervisor](agent-supervisor.md)
- How the oIDE server is attached: [mcp-server](mcp-server.md)
- Settings › Antigravity: [screen-settings](screen-settings.md)

## Providers

- **Where the provider is stored.** `AgentSpec.provider` and `AgentSummary.provider` are `claude` (unset) or `antigravity`
  (`packages/protocol/src/agent.ts`). Use `providerOf()` to read them.
- **Drivers.** The supervisor picks a driver by provider: `ClaudeCliDriver`, or `AcpDriver` for Antigravity.
  It builds the launch with `buildLaunch` or `buildAntigravityLaunch`. Each CLI has its own
  `SettingsProvider` port (`cli()` for Claude Code, `providerCli('antigravity')` for agy).
- **Max running.** `accountOf()` returns the Claude Code account, or `antigravity` for every Antigravity agent.
  Max running therefore applies to each CLI account on its own (extends ADR 0024).

## Finding agy

`detectAntigravity()` (`packages/agent-core/src/cli.ts`) looks in these places, in order:
1. Settings › Antigravity › CLI path.
2. `agy` on PATH.
3. The installer's folder: `%LOCALAPPDATA%\agy\bin\agy.exe` on Windows, or `~/.local/bin/agy`, Homebrew and `/usr/local/bin` elsewhere.
   The Windows installer does not add its folder to PATH.

It then runs two commands:
- **`agy --version`.** The tested range is `TESTED_AGY_RANGE`, 1.5.0 to 1.99.99.
- **`agy models`.** Output is a "Fetching…" line, then `slug<TAB>label` lines, parsed by `parseAgyModels`. The slugs carry the thinking level,
  for example `gemini-3.8-flash-low`. agy also offers `claude-sonnet-4-6`, `claude-opus-4-6-thinking` and
  `gpt-oss-120b-medium`.

`AgyCliService` in main detects agy at start and when the path changes. It emits `providers.cliChanged` and
learns the sign-in state from agents. `OIDE_AGY_PATH` overrides the path for tests and e2e.

## Sign-in

agy keeps its sign-in in the OS keyring. A fresh `--app-data-dir` was still signed in, so there is one
Antigravity sign-in. Sign in (Settings › Antigravity, the status bar) opens the sign-in dialog. It runs
the user's own `agy` in a terminal (`providers.openSignIn`), and agy signs in with Google on its first run.

oIDE never calls ACP `authenticate`, never reads the keyring or `~/.gemini`, and passes no credential.
Google's documented alternatives (`GEMINI_API_KEY`, ADC: `AGY_ENV_ALLOW_LIST`) are passed through only
when the user set them.

## Launch

`buildAntigravityLaunch()` (`packages/agent-core/src/acp/launch.ts`) builds the launch.

**Command line.** It runs `agy acp`, adds `--dangerously-skip-permissions` for Bypass, then adds Settings ›
Antigravity › Extra flags. `filterAgyFlags` drops oIDE's own flags in any spelling and drops bare words. A separate value is allowed only for agy's value flags (`--log-file`, `--cli_log_file`); any other value must be written `--flag=value`.

**Env.** The shared allow-list, plus Google's sign-in variables, plus `OIDE_AGENT_ID`. `CLAUDE_*` and
`ANTHROPIC_*` are never passed.

**Refused launches.** It refuses a custom model, a Claude Code account, a subagent-model or routed
strategy, and the project folder. It refuses Bypass unless Settings › Antigravity › Allow Bypass is on.
In an untrusted project it also refuses a worktree with `.agents/hooks.json`, `.agents/mcp_config.json`, or
(not seen being read, refused to be safe) `.agents/settings.json`, `.gemini/settings.json` or
`.gemini/antigravity-cli/settings.json`.

**What the driver sends.** The ACP part of the plan:
- `mcpServers` from `registerAgent().acpServers`, with `oide` first. Secrets are filled in, and SSE entries are left out because agy speaks Streamable HTTP only.
- `modelId`, which is left out for `default`, meaning agy picks.
- `modeId`.
- `systemPromptAppend`: the oIDE contract with agy's tool names (`mcp_oide_submit_for_review`), plus the system-prompt techniques.
- `autoAllow`: oIDE's read-only tools and extension tools marked read-only, minus anything an ask rule names.
- `autoDeny`: extension tools that are off.
- `denyRules`: the project's and Settings' deny rules, checked before `autoAllow` (`agyRuleMatches`: a tool name, an exact rule, or `run_command(prefix:*)`).
- A warning when deny rules or switched-off tools exist and the mode is Auto or Bypass (see Permissions).
- `bypass`.

## Session

`AcpDriver` (`packages/agent-core/src/acp/driver.ts`) runs the session.

**Starting.** It sends `initialize` with `clientCapabilities.fs` and `terminal` off; agy uses its own
tools either way. Then it sends:
- `session/new` with `{cwd, mcpServers, _meta.antigravity.systemPrompt.append}`.
- `session/resume` instead after a restart. It resumes without replaying history. `session/load` replays and is the fallback.
- `session/set_model`, then `session/set_mode`, only when they differ from the session's own.

It then emits `init`, with the session id, model, mode, `cliVersion`, and agy's slash commands once listed.

**Prompts.** One `session/prompt` runs at a time; later messages wait their turn. Images go as
`{type:'image', mimeType, data}`. `/compact` works as a prompt.

**Stop.** `session/cancel` ends the turn with `stopReason: cancelled`. An open permission request is
answered `{outcome:'cancelled'}`.

**Modes.** agy's mode ids map to oIDE modes:

| agy mode | oIDE mode |
| --- | --- |
| `default` | `default` |
| `accept-edits` | `acceptEdits` |
| `auto` | `auto` |
| `plan` | `plan` |

Bypass is a launch flag, so switching into or out of it restarts the session.

**Model.** A model change uses `session/set_model` on the live session (`AgentHandle.setModel`), with no restart. The Focus header and the artifact panel have a menu of agy's models. "Antigravity's default" only updates the spec: the session keeps its model.

**Starting.** An agent counts as started only once agy reported its session (`init`). Until then its summary has no session id. A launch that failed before that, or a restart for a mode change while booting, starts again with `session/new` and the goal (with its attachments, shown once in the transcript), never `session/resume` of an id agy never gave. A session that cannot start ends its process at once and is no longer alive, so Resume launches a new one. A Pause before the first prompt went out holds it in the driver (`hasHeld`); Resume releases it (`releaseHeld`) once a running slot is free, like held messages.

**Errors.** A failure while the session starts is an `error{code:'spawn'}` (the agent shows as errored). A failed turn ends with a `result` carrying `apiErrorStatus` 500 (429 for quota).

| Error | Event |
| --- | --- |
| `-32000`, or "authentication required" / "not signed in" | `error{code:'auth'}` |
| `-32602 Unknown model ID` | `model_not_found` |
| `RESOURCE_EXHAUSTED` / 429 / quota text | `rate-limit` (unverified, see below) |

## Updates to events

`AcpTranslator` (`acp/translate.ts`) turns each `session/update` into oIDE events:

| `session/update` | oIDE event |
| --- | --- |
| `agent_message_chunk` | `partial` text, then one `assistant-text` |
| `agent_thought_chunk` | `partial` thinking, then one `thinking` |
| `tool_call` (agy adds `name`, `args`) | `tool-use` (name = agy's tool: `run_command`, `read_file`, `write_file`, `edit_file`, `update_steps`, `mcp_<server>_<tool>`) |
| `tool_call_update` completed / failed | `tool-result` (content blocks, diffs as "Wrote/Edited <path>", else `rawOutput`) |
| `update_steps` tool, ACP `plan` | `todos` |
| `usage_update {used, size}` | `context-usage` (the context ring) |
| `current_mode_update` | `mode-changed` |
| `available_commands_update` | `init.slashCommands` (re-sent only when the list changes) |
| prompt result `{stopReason, usage}` | `usage` (`totalsOnly`: per-turn sums, never the context) and `result` (`end_turn` → success; `cancelled` → `error_during_execution`, like an interrupted Claude Code turn) |
| `session_info_update`, `config_option_update`, `user_message_chunk` | ignored |

agy numbers its own requests with strings (`"1"`). The answer echoes them.

## Permissions

`session/request_permission` offers `allow` (`allow_once`) and `deny` (`reject_once`). The driver
answers it in this order:
1. If the tool is in `autoDeny`, it answers deny.
2. If the tool is in `autoAllow`, it answers allow.
3. Otherwise it calls `requestPermission`, which the supervisor wires to `OideMcpServer.requestPermission`.

That gives the same prompt as a Claude Code agent: on the tile, in Focus, as a notification. The
supervisor then applies the project's rules (trusted only) and Settings' rules, using agy's
`Tool(specifier)` names (`run_command(npm test)`, from `suggestRule`). "Always in <project>" saves such
a rule. Deny rules also match `run_command(git push:*)` prefixes, in every part of a compound command (`cd app && git push`), and they beat oIDE's own auto-allowed tools. Rules use agy's tool names: a Claude Code rule such as `Bash(rm:*)` does not apply to agy.

**Limit:** agy asks only for what its mode does not approve by itself. In Auto ("approve edits and safe commands")
and Bypass it runs some calls without asking, and oIDE never sees them, so deny rules and extension tools that are
switched off apply only to the calls agy asks about. The launch adds a warning to the transcript in that case;
Manual, Edit automatically and Plan have every command checked. MCP servers named `oide_*` or `oide-*` are not passed to agy,
since `mcp_oide_<x>_<y>` would look like oIDE's own tools.

agy asked before shell commands and oIDE's MCP tools. It did not ask before workspace edits under the
user's agy settings. This is why Antigravity agents stay in worktrees.

## Feature parity

| oIDE feature | Antigravity |
| --- | --- |
| Spawn, worktrees, parallel attempts, techniques, context chips, attachments (images) | yes |
| Permission prompts, Always rules, cap and deny-on-quit | yes |
| Deny rules and switched-off extension tools | yes for every call agy asks about; in Auto and Bypass agy runs some calls without asking (warned at launch) |
| Modes (Manual, Edit automatically, Auto, Plan) on the live session | yes |
| Bypass | yes; switching restarts the session |
| Model change on a running agent | yes (live, `session/set_model`; Focus header and artifact panel menus) |
| submit_for_review, set_title, artifacts and board tools, agents start agents, extension MCP tools | yes (over ACP `mcpServers`) |
| Artifact agents | yes (Agent CLI picker in the artifact panel) |
| Stop / resume / restart restore | yes (`session/cancel`, `session/resume`) |
| Todos, context ring, slash commands, `/compact` | yes |
| Work in the project folder | no (see Permissions) |
| Focus presets, routed / subagent-model strategies, effort control | no (one agy model slug) |
| Custom models, several accounts, plan-usage meters | no |
| Subagent views | no (agy's subagent steps were not seen in the stream) |

## Not verified

These could not be recorded:
- **The signed-out error shape.** It is taken from the docs: `-32000` "Authentication required".
- **The quota and rate-limit error shape.**
- **Whether subagent steps stream.**
- **`allow_always`.** agy 1.5.20 offered only allow and deny.

Re-record with `node tools/agy-fixtures/record.mjs` when agy changes.
