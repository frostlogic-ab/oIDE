## [2027-01-02] build | The orchestrator does not read an interruption as the person's words in an agent's conversation

`agent_read` gave the line Claude Code writes when a turn is stopped (`[Request interrupted by user]`) as a message from the
person, and it used up one of the few last messages the orchestrator asked for. `conversationMessages` in
`main/services/orchestrator-agents.ts` now leaves it out before it picks the last ones, by the same `CLI_INTERRUPT_NOTE` as
Focus and the orchestrator's own transcript. A message that only mentions the words further on stays. Telemetry: no change.
Page: [orchestrator](../pages/orchestrator.md).
