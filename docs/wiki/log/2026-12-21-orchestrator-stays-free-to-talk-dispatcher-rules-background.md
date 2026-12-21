## [2026-12-21] build | Orchestrator stays free to talk: dispatcher rules, background subagents, the nudge

- The orchestrator's contract gains "How you hand off work" (`ORCHESTRATOR_DISPATCH_RULES`): short turns, the owner of
  each kind of work (cards → the board's artifact agent, a set of cards → Plan with an agent, questions → a research
  agent, docs and designs → their artifact agent, code → an agent), split several requests, say who has the work,
  status from live state, and what to do on the nudge. Per CLI: Claude Code's `oide-lookup` background subagent
  (`--agents`, read-only, haiku), agy's `invoke_subagent`, none on Codex.
- Recorded on Claude Code 2.1.333 (`real-orchestrator-subagent.jsonl`, `record.mjs --orchestrator`): a turn that ends
  with a background subagent still running leaves the agent `running` until the report; the CLI takes the next message
  at once. The service now counts that as idle (`turnOver`), so the person's words go out at once.
- One `waiting` notice mid-turn when a turn runs past `ORCHESTRATOR_TURN_NUDGE_MS` with words waiting; the panel shows
  held words marked "waiting: read when the current step ends" (`OrchestratorStatus.waiting`).
- `orchestrator_turn` gains `waited` and `nudged`. Pages: [orchestrator](../pages/orchestrator.md#a-dispatcher-not-a-worker),
  [telemetry](../pages/telemetry.md).
