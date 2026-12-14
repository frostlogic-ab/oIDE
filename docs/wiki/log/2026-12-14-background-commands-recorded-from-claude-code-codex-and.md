## [2026-12-14] ingest | Background commands recorded from Claude Code, Codex and agy; ADR 0054 on stopping one

Sources: real runs on Windows 11 of Claude Code CLI 2.1.333, codex-cli 0.172.0 and agy 1.5.30, and each CLI's own
protocol schema (Claude Code's control-request schema in its binary, `codex app-server generate-ts --experimental`,
agy's ACP method names).

- Claude Code: `tools/fake-claude/record.mjs --background` records six sessions (finish, kill, timeout, watcher,
  turn-end, stop-task) as `tools/fake-claude/fixtures/real-background-*.jsonl`. Shell tasks share the `system/task_*`
  lines with subagents (`task_type: "local_bash"`); output is read with `Read` on the task's output file; a timed-out
  foreground command moves to the background, a timed-out background one is killed; a task that ends after the turn
  makes the CLI start a turn by itself. The CLI takes `stop_task` and `get_task_output` control requests. The
  recorder now trims hook output, the user's skills, plugins and connectors and streamed tool-input chunks from these
  fixtures, and no longer rewrites capability names like `msg_lifecycle_v1` as message ids.
- Codex: `real-background.jsonl` and `real-background-terminate.jsonl`: unified-exec commands keep their
  `commandExecution` item open across turns; the experimental `thread/backgroundTerminals/list` / `terminate` stop one.
- agy: `real-background.jsonl` and `real-background-kill-tree.jsonl`: `run_command` stays `in_progress` past the turn,
  `manage_task` reads or kills it, and a process tree ended from outside reads as an exit with code 1.
- Decision: [ADR 0054](../../adr/0054-stopping-an-agent-s-background-commands.md): `stop_task` for Claude Code,
  `thread/backgroundTerminals/terminate` for Codex, the process tree under the agent's own agy process for agy.
- Pages: [cli-integration](../pages/cli-integration.md#background-commands), [codex](../pages/codex.md#background-terminals),
  [antigravity](../pages/antigravity.md#background-commands), [index](../index.md).
- Tests: `parser.test.ts`, `codex/translate.test.ts` and `acp/translate.test.ts` replay every new recording; no line
  throws and none becomes an `unknown` event.
