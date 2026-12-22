# Antigravity agents (agy over ACP)

oIDE runs Antigravity agents with the user's own `agy`, Google's Antigravity CLI, driven over the Agent
Client Protocol. The decision is [ADR 0030](../../adr/0030-agent-cli-providers-and-antigravity-over-acp.md).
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
  Max running is one limit for the whole computer: Antigravity agents count toward it with every other agent
  (ADR 0024 amendment 2026-12-10).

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
learns the sign-in state from agents. Only the latest detection counts: an older one that answers later (`agy models`
can take 30 s) is dropped. Check again and closing the sign-in dialog call `recheck()`: an agent's earlier "not
signed in" reads "unknown" again (the user may just have signed in) until an agent reports again.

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
`ANTHROPIC_*` are never passed. Neither is the launch's `extraEnv` (the agent's MCP handshake secret, header values,
extension secrets): the Claude Code CLI needs it to expand its `mcp.json`, but agy gets its MCP servers over stdin
with the placeholders already filled in by `acpServers`. A stdio server whose secrets go through oIDE's launcher
gets the handshake secret in its own env entry (agy already holds it as the `oide` server's header); the server's
secrets reach only the server's own process. Launch nonces are single-use: if agy started the same stdio server twice
in one launch, the second start would be refused (not seen in any recording).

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
- `autoAllow`: oIDE's read-only tools, the orchestrator's everyday tools (for it only, [orchestrator](orchestrator.md#tools-that-do-not-ask)) and extension tools marked read-only, minus anything an ask rule names.
- `autoDeny`: extension tools that are off.
- `denyRules`: the project's and Settings' deny rules, checked before `autoAllow` (`agyRuleMatches`: a tool name, an exact rule, or `run_command(prefix:*)`).
- A warning when deny rules or switched-off tools exist and the mode is Auto or Bypass (see Permissions).
- `bypass`.

## Session

`AcpDriver` (`packages/agent-core/src/acp/driver.ts`) runs the session.

**Starting.** It sends `initialize` with `clientCapabilities.fs` and `terminal` off; agy uses its own
tools either way. Then it sends:
- `session/new` with `{cwd, mcpServers, _meta.antigravity.systemPrompt.append}`.
- `session/resume` instead after a restart. It resumes without replaying history. `session/load` replays and is the fallback;
  what it replays before its response line is read but not emitted, since the transcript already holds it. Updates
  after that response (slash commands, context usage) are the session's own and are shown.
- `session/set_model`, then `session/set_mode`, only when they differ from the session's own.

It then emits `init`, with the session id, model, mode, `cliVersion`, agy's slash commands once listed (also a list
agy sent while the session started), and
`planName`: the plan agy names in the session's `_meta.antigravity.tier` ("Antigravity Starter Quota").

**Prompts.** One `session/prompt` runs at a time; later messages wait their turn. The turn ends as its response
line is read (`JsonRpcPeer.request`'s `settled` callback), before the next line: agy may start a turn of its own
right after it. Images go as
`{type:'image', mimeType, data}`. `/compact` works as a prompt. oIDE's own text (context chips, artifact messages,
review feedback, merge-conflict and CI-failure instructions) names its tools as agy does (`mcp_oide_artifacts_read`):
`toStreamJson` and `describeContext` take an `OideToolName`, and the driver and launch pass `agyOideTool`, as
`agyContract` does for the system prompt. The user's own words are sent as they are. A goal built from a kanban card
(`goalForCard`) is written before the CLI is picked, so it names the tools without either prefix ("oIDE's board_read
tool"). Merge-conflict and CI-failure messages show in the transcript with the names this agent's CLI got.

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

**Model.** A model change uses `session/set_model` on the live session (`AgentHandle.setModel`), with no restart. The Focus header and the artifact panel have a menu of agy's models. "Antigravity's default" is not a model agy can switch to: for an agent whose session agy already reported, the supervisor refuses it (the agent would show "default" while its session keeps the old model), and the artifact panel does not offer it for a running agent. Before that it only updates the spec, and the new session opens on agy's default.

**Starting.** An agent counts as started only once agy reported its session (`init`). Until then its summary has no session id. A launch that failed before that, or a restart for a mode change while booting, starts again with `session/new` and the goal (with its attachments, shown once in the transcript), never `session/resume` of an id agy never gave. A session that cannot start ends its process at once and is no longer alive, so Resume launches a new one. A Pause before the first prompt went out holds it in the driver (`hasHeld`); Resume releases it (`releaseHeld`) once a running slot is free, like held messages.

**Turns agy starts itself.** agy wakes the lead when its background subagents report back, outside any
`session/prompt` (seen live on 1.5.20: message chunks after the prompt's response), and sends nothing to mark where
such a turn ends. Work (message and thought chunks, plans, tool calls not yet finished: `AcpTranslator.isWork`) or
a permission request with no prompt running starts one; the driver ends it once agy has been quiet for
`BACKGROUND_SETTLE_MS` (5 s) with no tool call or permission prompt open, emitting its text and a `result` like a
prompt's turn. A message from the user takes it over without a result (`closeTurn`): the supervisor has already
marked the user's turn running, and a late result would settle it. Stop cancels it (`session/cancel`, result
`cancelled`); for 2 s after a Stop of any turn, what agy still sends starts no new turn, and after a Stop every
permission request is answered `cancelled` (auto-allowed tools too) until the next turn. Bookkeeping updates (`usage_update`, `session_info_update`) and late updates of finished tool
calls start nothing. What a replayed session (`session/load`) left open is closed when the session is ready.

**Quota.** When the plan's quota is used up agy answers with an ordinary message chunk and `stopReason: end_turn`,
not an error (recorded: `real-quota.jsonl`):
`⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 165h17m45s.`
`agyQuotaNotice` reads that line and the reset time ("165h17m45s", "1h 5m"). It counts only when it starts with
"⚠ " and ends the text (agy puts it last), so a model quoting it mid-reply does not trip it; the
translator drops it from the agent's text and ends the turn with `rate-limit {resetAt}` and a `result` with
`apiErrorStatus` 429, so the agent is rate-limited, never "has a question". oIDE never retries: the user resumes
the agent once the quota is back. Main keeps the reset time on agy's status (`CliInfo.rateLimitedUntil`, cleared by
the next turn that goes through, and at start seeded from Antigravity agents still rate-limited) for the status bar
and Settings › Antigravity, which show only that. In the status bar Antigravity is a dot in the one Agent CLIs chip
("3 CLIs"; its popover has agy's version, state and plan, and Settings › Antigravity); signed out or with its quota
used up it also gets its own amber chip ("Sign in to Antigravity", "Antigravity quota used up · resets in 6 d")
beside it ([desktop-shell](desktop-shell.md)). agy reports no usage meters over
ACP (no Session / Week percentages like Claude Code's `rate_limit_event`), only the plan's name and this notice.

**Errors.** A failure while the session starts is an `error{code:'spawn'}` (the agent shows as errored). A failed turn ends with a `result` carrying `apiErrorStatus` 500 (429 for quota).

| Error | Event |
| --- | --- |
| `-32000`, or "authentication required" / "not signed in" | `error{code:'auth'}` |
| `-32602 Unknown model ID` | `model_not_found` |
| `RESOURCE_EXHAUSTED` / 429 / quota text in an error | `rate-limit` (unverified, see below) |
| The "⚠ … quota reached … Resets in …" message (recorded) | `rate-limit {resetAt}`, `result` 429 |

## Updates to events

`AcpTranslator` (`acp/translate.ts`) turns each `session/update` into oIDE events:

| `session/update` | oIDE event |
| --- | --- |
| `agent_message_chunk` | `partial` text, then one `assistant-text` |
| `agent_thought_chunk` | `partial` thinking, then one `thinking` |
| `tool_call` (agy adds `name`, `args`) | `tool-use` (name = agy's tool: `run_command`, `read_file`, `write_file`, `edit_file`, `update_steps`, `invoke_subagent`, `mcp_<server>_<tool>`) |
| `tool_call_update` completed / failed | `tool-result` (content blocks, diffs as "Wrote/Edited <path>", else `rawOutput`) |
| `update_steps` tool, ACP `plan` | `todos` |
| `usage_update {used, size}` | `context-usage` (the context ring) |
| `current_mode_update` | `mode-changed` |
| `available_commands_update` | `init.slashCommands` (re-sent only when the list changes) |
| prompt result `{stopReason, usage}` | `usage` (`totalsOnly`: per-turn sums, never the context) and `result` (`end_turn` → success; `cancelled` → `error_during_execution`, like an interrupted Claude Code turn) |
| `session_info_update`, `config_option_update`, `user_message_chunk` | ignored |

agy numbers its own requests with strings (`"1"`). The answer echoes them.

## Tool rows

Focus and the Wall show agy's tools like Claude Code's (`toolLabel`, `permissionCopy`, `permissionView`,
`describeToolUse`), from agy's inputs (recorded on 1.5.20):

| agy tool and input | Shown as |
| --- | --- |
| `run_command {CommandLine, toolSummary}` | "Run git status", with "exit N" from agy's "Command exited with code N." (red when not 0) |
| `read_file {Path}` | "Read <path>"; consecutive reads merge into "Read N files" |
| `edit_file {Path, Target, Replacement}` | "Edit <path>" with an inline diff |
| `write_file {Path, Content}` | "Write <path>" with the new lines |
| `update_steps {steps}` | "Update plan" (and the todos) |
| `invoke_subagent {Prompt, Role, TypeName}` | a subagent card: "Delegate <Role>" |
| `mcp_<server>_<tool>` | "MCP: <server> <tool>"; oIDE's own as "Submit for review", "Set title: …" |
| another tool | its `toolSummary`, else its name |

## Subagents

agy delegates with `invoke_subagent {Prompt, Role, TypeName}` (recorded from an oIDE agent's session:
`real-load-subagents.jsonl`). The call completes at once with no output and the subagent runs in the background;
its steps are not streamed over ACP and its session is not in `session/list`. oIDE's `SubagentTracker` lists it
(name = Role, type = TypeName, task = Prompt, no tier) and shows it running after that empty result. agy wakes the
lead when subagents report; ACP does not say which, so when a turn agy started itself begins, the driver reports
every subagent still pending as done (`subagent-task {phase: notification, status: completed}`): "done" means agy
took their reports, which may have failed (on a used-up quota, for one). A wake while a prompt of the user runs
cannot be told apart from that turn, so its subagents stay running until the next wake or the process exits, which
stops any still running. An agy TypeName never takes the tier of an oIDE subagent of the same name. The Subagents panel therefore shows Antigravity subagents with their task and status, but
no transcript or report.

## Permissions

`session/request_permission` offers `allow` (`allow_once`) and `deny` (`reject_once`). The driver
answers it in this order:
1. If the tool is in `autoDeny`, it answers deny.
2. If the tool is in `autoAllow`, it answers allow.
3. Otherwise it calls `requestPermission`, which the supervisor wires to `OideMcpServer.requestPermission`.

That gives the same prompt as a Claude Code agent: on the tile, in Focus, as a notification. The
supervisor then applies the project's rules (trusted only) and Settings' rules, using agy's
`Tool(specifier)` names (`run_command(npm test)`, from `suggestRule`). "Always in <project>" saves such
a rule. Deny rules also match `run_command(git push:*)` prefixes, in every part of a compound command (`cd app && git push`), and they beat oIDE's own auto-allowed tools. Deny and ask rules written in Claude Code's syntax count as their agy equivalent (`claudeRuleForAgy`, `acp/rules.ts`), so the Settings › Permissions and `.oide/permissions.json` rules written before agy existed keep protecting the project: `Bash(rm:*)` and `PowerShell(…)` → `run_command(rm:*)`, `mcp__github__create_issue` → `mcp_github_create_issue`, `mcp__github` / `mcp__github__*` → every `mcp_github_` tool, `Read` → `read_file`, `Write` → `write_file`, and `Edit` / `MultiEdit` → `edit_file` and `write_file` (as in Claude Code, an Edit rule covers every file-editing tool). Ask rules match broadly (`agyAskRuleCovers`, like Claude Code's `askRuleCovers`): they keep a tool out of the auto-allowed ones and "Always" is never offered for it. Rules with no agy equivalent (`WebFetch`, `Grep`) or with a file path (`Read(./.env)`: agy's file tools are matched by name only) do not apply, and the launch lists them in a warning. Allow rules are not translated: only agy's own (`run_command(npm test)`) allow.

**Limit:** agy asks only for what its mode does not approve by itself. In Auto ("approve edits and safe commands")
and Bypass it runs some calls without asking, and oIDE never sees them, so deny rules and extension tools that are
switched off apply only to the calls agy asks about. The launch adds a warning to the transcript in that case;
Manual, Edit automatically and Plan have every command checked. MCP servers named `oide_*` or `oide-*` are not passed to agy,
since `mcp_oide_<x>_<y>` would look like oIDE's own tools.

agy asked before shell commands and oIDE's MCP tools. It did not ask before workspace edits under the
user's agy settings. This is why Antigravity agents stay in worktrees.

## Background commands

agy does report commands left running. Recorded with **agy 1.5.30** on 2026-12-14, Windows 11 (`record.mjs
background` and `background-kill-tree`; fixtures `real-background.jsonl`, `real-background-kill-tree.jsonl`; the
other fixtures stay 1.5.20). How oIDE stops one: [ADR 0054](../../adr/0054-stopping-an-agent-s-background-commands.md).

- **Launch.** `run_command` (`kind: "execute"`, title = the command) with `rawInput {CommandLine, WaitMsBeforeAsync:
  2000, IsDaemon?: true, NotificationTimeoutSeconds?: 30, toolSummary}`. Once `WaitMsBeforeAsync` passes the call stays
  `in_progress`, past the end of the turn; there is no launch result with an id.
- **Status and stop by the agent.** `manage_task` (`kind: "other"`, title "Run manage_task") with `{Action: "status" |
  "kill", TaskId: "<conversation id>/task-<n>"}`; its own update carries no output. After a kill the `run_command` call
  ends `failed` with `rawOutput {output: "Command was terminated by signal or canceled.\n\nCommand output:\n…",
  exit_code: -1}`.
- **End on its own.** `tool_call_update {status: "completed", rawOutput {output: "Duration: 15s\nCommand exited with
  code 0.\n\nCommand output:\n…", exit_code: 0}}`. With `NotificationTimeoutSeconds`, the prompt's turn stayed open
  until the command ended and the agent answered about it in the same turn. The model points at a log file under
  agy's `brain/<conversation>/.system_generated/tasks/task-<n>.log`.
- **Ended from outside** (ADR 0054's stop): on Windows the command runs as `agy.exe acp` → `pwsh.exe -Command …` →
  `node.exe tick.js`. `taskkill /T /F` on that pwsh made agy end the call `completed` with "Command exited with code
  1." (exit_code 1), and agy woke the agent with a completion notice on its own (message chunks with no prompt open,
  as in [Session](#session)). Nothing tells the agent it was a stop.
- ACP's client `terminal/*` methods are not used (oIDE sends `terminal: false`), and agy offers no ACP or `_`-method to
  list or stop a command.
- In oIDE: the translator puts `rawOutput.exit_code` on the tool-result; a `run_command` still open when its turn ends
  becomes an entry of the agent's `backgroundCommands` (id = the tool call id: agy's `TaskId` is not tied to the
  call), ended by the late update ([agent-supervisor](agent-supervisor.md#background-commands)). One with
  `NotificationTimeoutSeconds` that ends inside its turn is not listed.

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
| Reviewer agents (cross-vendor review) | yes: by default an Antigravity agent reviews Claude Code work and Claude Code reviews Antigravity work ([verification](verification.md#cross-vendor-review)); in Plan, reviewer tools and `read_file` allowed, `write_file` / `edit_file` / `run_command` denied without a prompt, in a throwaway worktree because agy edits without asking |
| Stop / resume / restart restore | yes (`session/cancel`, `session/resume`) |
| Todos, context ring, slash commands, `/compact` | yes |
| Work in the project folder | no (see Permissions) |
| Focus presets, routed / subagent-model strategies, effort control | no (one agy model slug) |
| Custom models, several accounts | no |
| Subagent views | partly: `invoke_subagent` subagents are listed with role, task and status (done when agy wakes the lead); agy streams no transcript or report |
| Plan usage | the plan's name, and a used-up quota with its reset time (status bar, Settings › Antigravity); no Session / Week meters |

## Not verified

These could not be recorded:
- **The signed-out error shape.** It is taken from the docs: `-32000` "Authentication required".
- **A quota or rate-limit *error*.** The quota notice as a message is recorded (`real-quota.jsonl`).
- **A live stream of a woken turn.** oIDE saw it live (an agent's events, then agy's notices with no prompt open)
  but kept no raw lines; `real-wake.jsonl` joins two real recordings in that order (`record.mjs --assemble-wake`).
- **Which subagent a woken turn reports**, and whether subagents of a cancelled lead keep running.
- **`allow_always`.** agy 1.5.20 offered only allow and deny.
- **An Antigravity reviewer outside Plan.** `real-review.jsonl` (agy 1.5.21) runs in Plan, where agy refused
  `write_file` itself; a reviewer that falls back to Default (an agy without Plan) has not been recorded, and there agy
  may write to its throwaway worktree.
- **A reviewer's `edit_file`** call: denied by name like `write_file`, but agy never tried it in a recording.
- **Background commands on macOS and Linux**: the shell agy starts there, its process group, and what agy reports
  after the tree is ended (ADR 0054's POSIX steps are unverified). Also whether `session/cancel` ends commands left
  running.

Re-record with `node tools/agy-fixtures/record.mjs` when agy changes.
