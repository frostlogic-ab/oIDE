## [2026-12-14] build | A shell command left running no longer keeps an agent Running after its turn

`AgentReducer.statusAfterResult` kept an agent `running` after its `result` whenever `backgroundTasks > 0`. Since
CLI 2.1.333 that list holds shell commands (`task_type: local_bash`) as well as async subagents, so an agent that
left `npm run dev` or a watcher running never reached has-question / ready-for-review (and an artifact agent's turn
never counted as done). The summary now carries `workingBackgroundTasks` (live tasks other than `local_bash`; every
task when the event has no list), and only that keeps a turn running. `backgroundTasks` is unchanged. Covered by
replays of `real-background-turn-end`, `real-background-stop-task`, `real-background-finish` and `real-subagent`
in `reducer.test.ts`. See [agent-supervisor](../pages/agent-supervisor.md).
