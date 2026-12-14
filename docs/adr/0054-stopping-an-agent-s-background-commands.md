# ADR 0054: Stopping an agent's background commands

- Status: accepted
- Date: 2026-12-14
- Departs from: the build brief's Stop, which ends a whole agent (interrupt, then the process tree; see
  [cli-integration](../wiki/pages/cli-integration.md#fallbacks)). This adds a stop for one command the agent left
  running, without stopping the agent. Builds on ADR 0030 (agy over ACP) and ADR 0040 (Codex over its app-server
  protocol), and on the rule that tests replay real CLI output only.

## Context
Agents start dev servers, watchers and long scripts in the background and leave them running: Claude Code's Bash
with `run_in_background` (or a foreground command past its `timeout`), Codex's unified-exec terminals, agy's
`run_command` with `WaitMsBeforeAsync`. Until now oIDE kept only a count of Claude Code's background tasks. Before
oIDE lists them and offers Stop, it must stop one without patching any CLI and without touching a process that is
not the agent's.

What the CLIs offer, from real recordings made on Windows 11 on 2026-12-14 (wiki:
[cli-integration](../wiki/pages/cli-integration.md#background-commands), [codex](../wiki/pages/codex.md#background-terminals),
[antigravity](../wiki/pages/antigravity.md#background-commands)):

- **Claude Code 2.1.333** takes a `stop_task {task_id}` control request on stdin. The task id is the one in
  `system/background_tasks_changed.tasks[]` and `system/task_started` (`task_type: "local_bash"`). The CLI kills the
  command and prints `task_updated {status: killed}`, `task_notification {status: stopped}` and a task list without
  it (`real-background-stop-task.jsonl`). It answers `success {}` even for an id it does not know, so the answer
  alone proves nothing. `get_task_output {task_id}` answers the output so far (`{output, total_bytes, truncated}`).
- **Codex 0.172.0** has `thread/backgroundTerminals/list` and `thread/backgroundTerminals/terminate {threadId,
  processId}`, offered only to a client that initializes with `capabilities.experimentalApi: true` (they are not in
  the stable generated schema). `terminate` answers `{terminated: true}`, then the command's open `commandExecution`
  item completes `failed` with exit code -1; a second call answers `{terminated: false}`
  (`real-background-terminate.jsonl`). `list` gives `osPid: null` on Windows, so there is no process id to use anyway.
- **agy 1.5.30** has no ACP or extension method for it (its own `manage_task {Action: kill}` is a tool only the
  model can call). On Windows the command runs as `agy.exe acp` → `pwsh.exe -Command <wrapper> <command>` → the
  command's processes: a subtree of the agent's own agy process. Ending that subtree from outside
  (`real-background-kill-tree.jsonl`) makes agy end the `run_command` call as `completed` with "Command exited with
  code 1.", and agy wakes the agent with a completion notice by itself.

## Decision
One stop mechanism per CLI, in the order of preference the card set: a CLI request first, then the process tree
under the agent's own CLI process, then a message to the agent.

1. **Claude Code: the `stop_task` control request.** oIDE sends
   `{"type":"control_request","request_id":…,"request":{"subtype":"stop_task","task_id":"<task id>"}}` through the
   driver's control channel (the same one as `interrupt` and `set_permission_mode`). A stop counts as done when the
   task's `task_notification` (`stopped`, or `completed` / `failed` if it ended first) or a task list without it
   arrives; if neither comes within 5 seconds, oIDE reports that the stop did not take. An `error` answer (an older
   CLI: "stop_task is not supported in this context") is shown as is; oIDE does not fall back to killing processes.
   oIDE sends the agent nothing: the CLI does not start a turn for a stopped task, and at its next turn the agent
   is told the task was "stopped by the user or by the app connected to this session".
2. **Codex: `thread/backgroundTerminals/terminate`.** The Codex driver initializes with `experimentalApi: true` and
   stops a command by its `processId` (from the `commandExecution` item, `source: "unifiedExecStartup"`). The stop is
   done when `{terminated: true}` comes back and the item completes; `{terminated: false}` means it had already
   ended. A `Method not found` answer (a Codex that dropped or renamed the experimental method) disables Stop for
   that agent with a notice; oIDE does not fall back to killing processes. Codex does **not** tell the agent
   (recorded: asked afterwards, it said the watcher was still running), so oIDE adds one line to the agent's next
   message: `[Sent by oIDE] The user stopped the background command <command>. Do not start it again unless asked.`
   Turning on `experimentalApi` adds notifications the translator ignores (`turn/moderationMetadata`,
   `thread/readState/changed`, `account/updated`); the recording replays them.
3. **agy: end the command's process tree, found under the agent's own agy process.**
   - Find: list processes, then walk **down** from the pid of the agent's `agy acp` child process (never up from a
     match), and take the top-most descendant whose command line contains the call's `rawInput.CommandLine`: the
     shell agy started for that call. Nothing outside that subtree can match, and never agy itself (ending agy is
     Stop agent). Two calls with the same command line are told apart by start time against the call's
     `tool_call`; when that is ambiguous, oIDE stops none and says so.
   - Windows: one `Get-CimInstance Win32_Process` query (pid, parent pid, command line, creation date), then
     `taskkill /pid <shell pid> /T /F` by absolute path, as `killTree` does. The creation date is checked again just
     before the kill, so a reused pid is never hit.
   - macOS / Linux (not yet verified on a real agy run): `ps -A -o pid=,ppid=,pgid=,lstart=,args=`; when the shell
     leads its own process group (pgid equals its pid and differs from agy's), `kill -TERM -<pgid>`, else `TERM` to
     each descendant from the leaves up; `KILL` whatever is left after 3 seconds.
   - The stop is done when agy ends the `run_command` call. agy reports it as an ordinary exit ("Command exited with
     code 1", status `completed`) and wakes the agent at once, so oIDE adds the same `[Sent by oIDE] …` line as for
     Codex to the agent's next message. The wake turn may already have reacted (for example by starting the
     command again) before that message: a known limit, the price of not patching agy.
4. **A message to the agent alone** (option 3 of the card) is used for no CLI: it cannot stop anything while the
   agent is busy or idle, and it costs a turn.

**In the transcript**, a stop is shown the same way for every CLI: a notice row "You stopped `<command>`" at the
moment of the click (an oIDE-originated event, so it is never confused with what the CLI reports), then the
command's own end as the CLI reports it (Claude Code `stopped`; Codex `failed`, exit -1; agy exit code 1), on the
command's tool line. The list of background commands, the event and IPC names (`agents.stopBackgroundCommand`) and
the telemetry event (CLI and outcome only) belong to the cards that build them.

## Consequences
- Claude Code and Codex stops go through the CLI, so the CLI's own bookkeeping, output file and notices stay right;
  oIDE never guesses a pid for them.
- Codex now runs with its experimental API switched on for every agent. An experimental method can change in any
  release; the weekly compatibility recording and the `Method not found` path catch it. If it goes away, an
  amendment moves Codex to the process tree like agy.
- agy's stop depends on its process layout (a shell child of `agy acp` per command). If agy starts running commands
  elsewhere (a helper process, a sandbox), the walk finds nothing and Stop says so rather than kill something else.
- The agent learns about a stop only from the CLI (Claude Code) or from oIDE's line on its next message (Codex, agy).
  An agent that is idle is not woken by oIDE.
- Tests replay `tools/fake-claude/fixtures/real-background-*.jsonl`, `tools/codex-fixtures/fixtures/real-background*.jsonl`
  and `tools/agy-fixtures/fixtures/real-background*.jsonl`; the recorders (`record.mjs --background`, `background`,
  `background-terminate`, `background-kill-tree`) make them again for a new CLI version.
