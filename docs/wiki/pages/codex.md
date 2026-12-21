# Codex agents (codex over its app-server protocol)

oIDE runs Codex agents with the user's own `codex`, OpenAI's Codex CLI, driven over Codex's own app-server protocol.
The decision is [ADR 0040](../../adr/0040-codex-over-its-app-server-protocol.md), which extends
[ADR 0030](../../adr/0030-agent-cli-providers-and-antigravity-over-acp.md). Every shape on this page was checked
against **codex-cli 0.172.0** on 2026-12-01: recorded (`tools/codex-fixtures`) or run live (the conformance test).
The CLI's help output is the raw source [codex-cli-help-0.172.0.txt](../raw/codex-cli-help-0.172.0.txt).

Related pages:
- The second provider, and the model this one follows: [antigravity](antigravity.md)
- The Claude Code side: [cli-integration](cli-integration.md)
- Queueing and permissions: [agent-supervisor](agent-supervisor.md)
- Settings › Codex: [screen-settings](screen-settings.md); Spawn's Agent CLI picker: [screen-spawn](screen-spawn.md)
- The rules every CLI follows: [constraints](constraints.md)

## How Codex is driven

What step 1 of the card found, on this machine:

| Question | Answer (codex 0.172.0) |
| --- | --- |
| Does Codex speak ACP? | No. Zed's `codex-acp` is a separate adapter binary, which oIDE does not use (hard rule 1). |
| Its own protocol for another program? | Yes: `codex app-server` (stdio by default), newline-delimited JSON-RPC 2.0 without the `jsonrpc` field (it accepts one). The CLI prints its schema: `codex app-server generate-ts` / `generate-json-schema`. |
| Permission before a tool call, answered by another program? | Yes: server requests `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` (answer `{decision: accept \| decline \| cancel}`), and `mcpServer/elicitation/request` with `_meta.codex_approval_kind: "mcp_tool_call"` before an MCP tool (answer `{action: accept \| decline \| cancel}`). Tools an MCP server marks `readOnlyHint` run without asking. |
| MCP servers per session? | `config` overrides of `thread/start`: `mcp_servers.oide.url` and `mcp_servers.oide.http_headers` (`X-Oide-Secret`). Sent over stdin; nothing is written to Codex's config. |
| Resume after a restart? | `thread/resume {threadId, excludeTurns: true}` in a new process; the thread id is Codex's (`thread.id`). |
| Modes and models? | No modes; an approval policy (`untrusted`, `on-request`, `never`) and a sandbox (`read-only`, `workspace-write`, `danger-full-access`), per thread and per turn (`turn/start` overrides). Models from `codex debug models` (`gpt-6-luna`, `gpt-5.6-terra`, `gpt-5.6-luna` listed; hidden ones left out). |
| Sign-in? | `codex login` (ChatGPT in the browser); `codex login status` prints "Logged in using ChatGPT" on stderr. |

## Finding codex

`detectCodex()` (`packages/agent-core/src/cli.ts`) looks in Settings › Codex › CLI path, then `codex` on PATH,
then the installer's folder: `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe` on Windows (verified; not on
PATH), `~/.local/bin/codex`, Homebrew and `/usr/local/bin` elsewhere (not verified). It runs `codex --version`
(tested range `TESTED_CODEX_RANGE`, 0.172.0 to 0.999.999), `codex debug models` (`parseCodexModels`) and
`codex login status` (`parseCodexLoginStatus`: "Logged in" is yes, a failed run is no). `CodexCliService` in main
(`ProviderCliService`, shared with Antigravity) detects at start and when the path changes, and learns the plan,
usage windows and a used-up quota from agents (the usage windows are dropped when Codex is found signed out, by an
agent or by `codex login status`, and when the plan type changes). `OIDE_CODEX_PATH` overrides the path in tests and e2e; e2e points it
at a path that does not exist, so tests never run the machine's own Codex.

## Sign-in

Settings › Codex › Sign in (and the status bar's "Sign in to Codex" chip, shown beside the Agent CLIs chip when signed out; [desktop-shell](desktop-shell.md)) opens the sign-in dialog with a terminal
running the user's own `codex login`. oIDE never reads `auth.json` in the Codex home, its locks, or the keyring item
"Codex Auth", and passes no credential; `CODEX_HOME`, `OPENAI_API_KEY` and `CODEX_API_KEY` reach Codex only when the
user set them (`CODEX_ENV_ALLOW_LIST`). The recorder never calls `account/read` (it answers with the account's
email) and refuses to write a fixture that holds an email or an account id.

## Launch

`buildCodexLaunch()` (`packages/agent-core/src/codex/launch.ts`):
- **Command line.** `codex app-server` plus Settings › Codex › Extra flags filtered by `filterCodexFlags`: only
  `--enable`, `--disable`, `--strict-config` and `-c` for model tuning keys (`model_reasoning_effort`,
  `model_verbosity`, …). The transport, `--remote`, sign-out, `--dangerously-bypass-approvals-and-sandbox`,
  `--dangerously-bypass-hook-trust` and any other `-c` key are dropped with a warning.
- **Env.** The shared allow-list, Codex's home and OpenAI's key variables, `OIDE_AGENT_ID`. No `CLAUDE_*`,
  `ANTHROPIC_*` or `extraEnv` (MCP secrets reach Codex over stdin).
- **Refused launches.** A custom model, a Claude Code account, a routed or subagent strategy, the project folder,
  Bypass unless Settings › Codex › Allow Bypass is on, and in an untrusted project a worktree with a `.codex/` folder
  (project config, hooks, approval `rules/`, MCP servers). A reviewer in any mode but Manual or Plan, or in a worktree
  with a `.codex/` folder in any project.
- **A reviewer** (`reviewOf`, ADR 0034 amendment 2026-12-02; [verification](verification.md#a-codex-reviewer)):
  `--disable` for `CODEX_REVIEWER_DISABLED_FEATURES` (apps, plugins, hooks, multi_agent, browser_use, computer_use,
  image_generation), the reviewer contract as `developerInstructions`, the read-only sandbox with oIDE declining file
  changes (Plan), `web_search: "disabled"` and `project_doc_max_bytes: 0` (the branch's `AGENTS.md` stays out of
  its instructions), `autoAllow` = only `mcp__oide__review_diff` and
  `mcp__oide__submit_verdict`, and every MCP server Codex lists (`mcpServerStatus/list`) but oIDE's switched off for
  its thread (`mcp_servers.<name>.enabled = false`).
- **What the driver sends** (`CodexLaunch`): MCP servers (`codexMcpConfig`; names that are not a TOML key, contain
  `__` or start with `oide_` are left out), the model (none for `default`), the mode's approval policy and sandbox,
  `developerInstructions` (the contract with Claude Code's tool names, without the ToolSearch hint, plus
  techniques), `autoAllow` (oIDE's own tools; more [for the orchestrator](orchestrator.md#tools-that-do-not-ask)), `autoDeny` (extension tools that are off), `denyRules`.

## Session

`CodexDriver` (`packages/agent-core/src/codex/driver.ts`): `initialize` → `initialized` → `thread/start` (or
`thread/resume`; a failed resume starts a new thread and says so) → `init` (thread id, model, `cliVersion`,
`slashCommands: ['compact']`, `planName` once Codex names the plan). One turn at a time: `turn/start {input}`; the
turn ends at `turn/completed` (not at the request's answer). A turn Codex starts itself (`turn/started` with none
running) is shown like any other. Images go as `{type: 'image', url: 'data:…'}` (recorded). `/compact` alone
becomes `thread/compact/start`, which Codex runs as a turn with a `contextCompaction` item (recorded).

**Stop** sends `turn/interrupt {threadId, turnId}`; open approvals are answered `cancel`; the turn ends
`interrupted` (a result like an interrupted Claude Code turn). A Stop before the turn's id is known is sent as soon as
it is.

**Modes** apply from the next turn (`turn/start` `approvalPolicy` and `sandboxPolicy`), with no restart, Bypass too
(a turn already running keeps the policy it started with). New Codex agents start in **Edit automatically**
(Settings › Codex › Default mode): in Auto, Codex writes and runs inside its sandbox without asking oIDE, so
protected paths (`.oide/`, `.claude/`, `.mcp.json`, `.codex/`) and deny rules would not be checked.

| oIDE mode | Approval policy | Sandbox | oIDE answers itself |
| --- | --- | --- | --- |
| Manual | `untrusted` | `workspace-write` | nothing |
| Edit automatically | `untrusted` | `workspace-write` | file changes inside the worktree (every path, no link, no protected path, no deny rule) |
| Auto | `on-request` | `workspace-write` | nothing; Codex runs what its sandbox allows without asking (recorded: real-auto.jsonl) |
| Plan | `untrusted` | `read-only` | declines file changes (the sandbox does not stop an accepted change: real-plan.jsonl) |
| Bypass | `never` | `danger-full-access` | no requests at all (real-bypass.jsonl) |

**Model** changes apply from the next turn (`turn/start` `model`). "Codex's default" is never sent: a thread Codex
started cannot go back to it (the supervisor refuses, as for Antigravity).

## Notifications to events

`CodexTranslator` (`codex/translate.ts`):

| Codex | oIDE event |
| --- | --- |
| `item/agentMessage/delta` | `partial` text |
| `item/completed` `agentMessage` | `assistant-text` (the last one is the result's text) |
| `item/reasoning/*Delta`, `item/completed` `reasoning` | `partial` thinking, `thinking` |
| `commandExecution` started / completed | `tool-use` `Bash {command, cwd}`, `tool-result` (output; error for failed, declined or a non-zero exit) |
| `fileChange` | `tool-use` `Write {file_path, content}` for one new file, else `Edit {file_path, files, diff}`; result "Edited / Wrote / Deleted <path>" |
| `mcpToolCall` | `tool-use` `mcp__<server>__<tool>`, result text or error |
| `webSearch` | `WebSearch {query}` |
| `contextCompaction`, `thread/compacted` | `compact` started / done |
| `turn/plan/updated` | `todos` (from the schema; not seen in a recording) |
| `thread/tokenUsage/updated` | `context-usage` (last request's tokens of `modelContextWindow`); per-turn `usage` (`totalsOnly`, cached input apart) |
| `account/rateLimits/updated` | `plan-usage` per window (`43200m` = 30 days on a free plan) → Settings › Codex and the status-bar Codex meter |
| `turn/completed` | `result`: success, `error_during_execution` (interrupted), or failed with Codex's `codexErrorInfo` |
| `warning`, `configWarning`, a failed MCP server | `stderr` note |

| Failed turn (`codexErrorInfo`) | oIDE |
| --- | --- |
| `modelNotFound` (recorded: real-badmodel.jsonl) | `error{code:'model_not_found'}`, result 404 |
| `unauthorized` | `error{code:'auth'}` → Codex shows as signed out |
| `usageLimitExceeded`, `rateLimitExceeded`, `sessionBudgetExceeded` (not recorded) | `rate-limit` → the agent waits, oIDE never retries |
| anything else | `error{code:'api_error'}`, result 500 |

## Permissions

Each request goes deny rules first (`codexRuleMatches`, Claude Code's syntax: `Bash(git push:*)` on every part of a
compound command and on every form of the command: shown, raw line, Codex's parsed actions; `Edit` covers `Write`;
`mcp__github` covers the server's tools), then a Stop (answered `cancel`), then oIDE's own tools (allowed), then
the user through `OideMcpServer.requestPermission`: the same prompt on the tile, in Focus and as a notification as a
Claude Code agent's. The supervisor applies "Always" and the project's (trusted only) and Settings' allow rules with
Claude Code's names, so "Always" saves `Bash(git log --oneline -1)`. The shown command is the command line without
its shell wrapper only for a known shell with its own command flag (`pwsh -Command '…'`, `bash -lc '…'`); anything
else is shown and matched whole. Rules with a path (`Edit(src/**)`) or a tool Codex has no counterpart for
(`Grep`, `WebFetch`) do not apply and are listed in a launch warning; so is the fact that Auto and Bypass let Codex
run some calls without asking. In **every** mode Codex runs commands it knows to be safe (reading a file, listing a
folder: `Get-Content README.md` ran without a request in real-tools.jsonl), so a command deny rule never sees them;
the launch warns when command deny rules exist. MCP form elicitations from a server itself are declined (oIDE shows no MCP forms);
extra-permission requests, user-input questions, sign-in token refreshes and dynamic tools are refused. A file change
of another Codex thread (a subagent) is named by its own `item/started`, so its prompt shows its files.

An agent started by a Codex agent (`agents_start`) is a Codex agent; a model Codex does not list is refused.
Autopilot starts Codex agents only while Codex is found and not signed out. The governor (Autopilot and Schedules)
holds a Codex start at Settings › Agents › Autopilot's usage ceiling: the highest percent used of the usage windows
Codex reported that have not reset (`codexUtilization`, from `account/rateLimits/updated`), and while Codex is known
to be signed out (`signed_out`).

## Background terminals

Codex does report commands left running (unified exec, feature `unified_exec` on by default). Recorded with codex
0.172.0 on 2026-12-14, Windows 11, Bypass (`record.mjs background` and `background-terminate`; fixtures
`real-background.jsonl`, `real-background-terminate.jsonl`). How oIDE stops one:
[ADR 0054](../../adr/0054-stopping-an-agent-s-background-commands.md).

- **Launch.** The model's shell call becomes `item/started {item: {type: "commandExecution", command: "\"…pwsh.exe\"
  -Command 'node tick.js'", processId: "14125", source: "unifiedExecStartup", status: "inProgress"}}`. `processId` is
  Codex's own session number, not an OS pid. When the command outlives its yield time, the item simply stays
  `inProgress`: there is no separate "moved to background" notice, and `turn/completed` comes with it still open.
- **Output.** `item/commandExecution/outputDelta` keeps arriving after `turn/completed` and during later turns, still
  under the **turn id that started it**. The model reads or writes to the session with its stdin tool, seen as
  `item/commandExecution/terminalInteraction {itemId, processId, stdin}`: `""` for a poll, `"\u0003"` for Ctrl-C.
  These add no row in oIDE.
- **End.** `item/completed` with `status` `completed` / `failed`, `exitCode` and the whole `aggregatedOutput`, possibly
  turns later (the translator then adds the Bash row's result in that later turn, by the same tool id). Ctrl-C from
  the agent: `failed`, exit code 1. A command that ended inside the turn it was started in (`later.js`, 15 s) completed
  there, before the turn's last message.
- **Stop from the client** (experimental, only with `initialize {capabilities: {experimentalApi: true}}`; not in the
  stable schema of `codex app-server generate-ts`, listed with `--experimental`):
  `thread/backgroundTerminals/list {threadId}` → `{data: [{itemId, processId, command: "node tick.js", cwd, osPid: null,
  cpuPercent: null, rssKb: null}], nextCursor}`; `thread/backgroundTerminals/terminate {threadId, processId}` →
  `{terminated: true}`, then `item/completed {status: "failed", exitCode: -1}`; again → `{terminated: false}`; list →
  `{data: []}`. `thread/backgroundTerminals/clean {threadId}` (all of them) exists too, unrecorded. Codex does not tell
  the agent: asked next turn, it said the watcher was still running. With `experimentalApi` Codex also sends
  `turn/moderationMetadata`, `thread/readState/changed` and `account/updated` (ignored by the translator).
- The driver still initializes with `experimentalApi: false`; ADR 0054 turns it on when Stop is built.
- In oIDE: the translator puts the item's `processId` in the Bash tool-use input and its `exitCode` on the
  tool-result; a command still open at `turn/completed` becomes an entry of the agent's `backgroundCommands` (id =
  `processId`), ended by its late result ([agent-supervisor](agent-supervisor.md#background-commands)).

## Feature parity

| oIDE feature | Codex |
| --- | --- |
| Spawn, worktrees, parallel attempts, techniques, context chips, image attachments | yes |
| Permission prompts, Always rules, deny rules, cap and deny-on-quit | yes (in Auto and Bypass, for the calls Codex asks about) |
| Modes on the live session, Bypass | yes, from the next turn |
| Model change on a running agent | yes, from the next turn |
| submit_for_review, set_title, artifacts and board tools, agents start agents, extension MCP tools | yes |
| Artifact agents, Autopilot starts | yes (Agent CLI picker; Settings › Agents › Agent CLI for new agents) |
| Stop / resume / restart restore | yes (`turn/interrupt`, `thread/resume`) |
| Context ring, `/compact` | yes |
| Plan usage | the plan type and its usage windows (Settings › Codex, the status bar's Codex meter, which never gives way on a narrow bar); the governor's usage ceiling reads them for Autopilot and scheduled Codex starts |
| Reviewer agents | yes: Codex reviews other agents' work read-only (Settings › Agents › Reviewer `codex`, or first in the order for Another CLI); Claude Code reviews Codex work by default |
| Work in the project folder, focus presets, routed / subagent strategies, effort control, custom models, Claude Code accounts | no |

## Tests

- `tools/codex-fixtures/record.mjs` records real sessions (user's own signed-in Codex, by hand); it scrubs the
  scratch path, home folder, machine name, installation id, MCP URL and secret, and refuses a fixture with an email
  or account id. `bin/codex-replay.mjs` replays one (`--enable=replay-fixture:<name>` through Extra flags, or
  `CODEX_REPLAY_FIXTURE`), answers `--version`, `login status` and `debug models` from the recorded outputs, and makes
  the recorded oIDE MCP tool calls for real.
- `codex/driver.test.ts`, `translate.test.ts`, `launch.test.ts` replay recordings; `test/integration/codex.test.ts`
  runs Codex agents through main's services (prompt answered, Stop, restart and resume, Max running shared with every other agent);
  `test/conformance/real-codex.test.ts` runs the same flows against the real Codex (`OIDE_REAL_CODEX=1`; passed on
  codex 0.172.0 on 2026-12-01).
- `real-review.jsonl` (`record.mjs review`, 2026-12-02): a Codex reviewer launched as oIDE launches one; replayed in
  `codex/driver.test.ts` and `test/integration/reviewer-cross-vendor.test.ts`. `launch.test.ts` and
  `reviewer.test.ts` check that the recorder's contract and first message are the ones oIDE sends.

## Not verified

- A used-up plan (`usageLimitExceeded`, `rateLimitReachedType` set): handled from the schema, never seen.
- The signed-out output of `codex login status`, and a turn's `unauthorized` error.
- `turn/plan/updated`: Codex wrote its plan as text in every recording.
- Install folders on macOS and Linux; Codex installed by npm on Windows (on PATH, so found there).
- Which `.codex/` files Codex reads in a worktree it does not trust: the whole folder is refused to be safe.
- Background terminals on macOS and Linux (`osPid` there), `thread/backgroundTerminals/clean`, and what
  `turn/interrupt` does to a terminal left running.

Re-record with `node tools/codex-fixtures/record.mjs` when Codex changes.
