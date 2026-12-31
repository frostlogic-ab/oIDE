# Subagents (`SubagentTracker`)

Every subagent view (Wall chips, Focus agent tree, subagent cards, Subagents tab, timeline, per-subagent
transcript and context ring) comes from one `SubagentTracker` per agent, inside the agent's
`AgentReducer` (`packages/agent-core/src/subagents.ts`). oIDE never starts subagents itself.
Raw facts: [cli-integration](cli-integration.md); questions 8 to 10: [open-questions](open-questions.md).
Owner: [agent-supervisor](agent-supervisor.md).

## What the CLI sends (2.1.325, `--forward-subagent-text`)

1. The lead calls the `Agent` tool (older CLIs: `Task`) with `{subagent_type, description, prompt}`.
2. `system/task_started {task_id, tool_use_id, description, subagent_type, is_backgrounded}` and
   `system/background_tasks_changed {tasks:[…]}` when it runs async.
3. The lead's `tool_result` for the Agent call: the report (foreground) or
   `"Async agent launched successfully…"` (async). With async runs the lead's turn can end (`result`)
   while the subagent keeps working.
4. Subagent `assistant` / `user` lines, each with `parent_tool_use_id` = the Agent tool_use id, including its
   tool_use blocks, tool_results and `usage`.
5. `system/task_progress {last_tool_name, usage.total_tokens}`, `system/task_updated {patch:{status:"completed"}}`,
   `system/task_notification {tool_use_id, status, summary}`, `background_tasks_changed {tasks:[]}`.
6. The CLI wakes the lead with a new turn (new `init`, assistant text, `result`) without a user message.
   The reducer puts an idle agent (has-question, turn-ended, waiting-on-job, ready-for-review) back to running on the lead's first
   thinking, text or tool call in that turn, so the tile says Running while the lead acts on the report.

## Mapping

| Shown | Derived from |
| --- | --- |
| Exists, name, task | Lead `tool-use` of `Agent`/`Task`: `description` (name), `prompt` (task) |
| Tier, model, effort | `subagent_type` matched to the `--agents` definitions (`simple-task` / `standard-task` / `complex-task` → tier and slot) via `subagentTiers(strategy)`; on a routed strategy a research agent's `code-researcher` and `web-researcher` show the standard slot and `fact-checker` the complex one ([research](research.md) › Its subagents); other types (and the research ones off a routed strategy) get tier `custom`, with the model from their own `usage` |
| Status | `queued` at the tool_use; `running` on `task_started` or the first tagged event; `needs-permission` while a prompt for one of its tool calls is pending; `done` / `error` / `stopped` from `task_notification` / `task_updated` status or the lead's tool_result; anything still running is `stopped` on process exit |
| Transcript | Tagged events (no partials), up to 2000 per subagent: `supervisor.subagentTranscript(agentId, subId)` |
| Tokens and context ring | Tagged `usage` events, de-duplicated by message id; `contextUsed` = latest input + cache read + cache creation; `contextWindow` from the subagent's own model (learned window, else the table) |
| Report | `task_notification.summary`, or the lead's tool_result content (foreground) |
| Timeline | `startedAt` / `endedAt` (event timestamps) |
| "Subagents have used 38% of this agent's tokens" | `tracker.tokenShare(leadUsage)` → `supervisor.subagentTokenShare(agentId)` |
| Chip counts ("2 of 3 running", "1 needs you") | `tracker.counts()` |
| Permission attribution | The prompt's `tool_use_id` looked up in the tool ids seen inside each subagent (`ownerOfToolUse`) |
| Stop subagent | `requestStop(id)`; the supervisor denies its pending and next prompts with a stop message. Offered in the Focus subagent header and Inspector, and in the right-click menu of a subagent chip on a Wall tile or a subagent row in the Focus agent list (`lib/subagentMenu.ts`) |

Every change is also emitted as a `subagent` event (persisted) so Focus can rebuild history.

## A research agent's subagents

A research agent ([research](research.md)) gets its own named subagents through `--agents` on every strategy:
`code-researcher`, `web-researcher` and `fact-checker` (`RESEARCH_AGENT_NAMES`, `researchAgents(strategy)` in
`args.ts`), plus the routed three on a routed strategy. A definition has no `model` off a routed strategy
(`SubagentDefinition.model` is optional): the subagent inherits the lead's model, or `CLAUDE_CODE_SUBAGENT_MODEL`.
`web-researcher` and `fact-checker` have a fixed `tools` list, since they read web pages ([research](research.md#who-reads-web-pages)).
The tracker treats them like any other subagent; `subagents.test.ts` replays a real research run
(`real-research-subagents.jsonl`, [cli-integration](cli-integration.md) › A research agent's subagents): both
appear with their names, reports and models, and their web calls and a refused Edit are attributed to them.
