## [2026-12-14] ingest | Auto mode denials recorded

Recorded the real Claude Code CLI 2.1.333 in Auto mode, launched like an artifact agent (`record.mjs --auto`, with
`prompt-server.mjs` standing in for oIDE's `mcp__oide__permission_prompt`). New fixtures `real-auto-denied.jsonl`,
`real-auto-denied-repeated.jsonl` and `real-auto-denied-repeated-prompt-calls.jsonl`. Findings, in
[cli-integration](../pages/cli-integration.md#auto-mode-denials):

- A block is an `is_error` tool_result with the text "Permission for this action was denied by the Claude Code auto
  mode classifier. Reason: [Undermining Oversight]. …" and `tool_result_meta` `non_execution_kind:"automode-blocked"`.
  No prompt and no `system` event. The turn's `result` lists it in `permission_denials`. The model ends the turn; the
  CLI never aborts it.
- The classifier let `curl … | sh` run when the user typed it, and blocked it when it came from a file the agent
  followed.
- After three blocks in the session, the CLI handed later blocked commands to the permission prompt tool, so they
  reached the person.
- A person's deny and a rule deny differ from an Auto block in `non_execution_kind` and `permission_decision`.

fake-claude's Auto mode now does the same (new `auto-denials` scenario, [testing](../pages/testing.md#fixtures)).
`card-budget.test.ts` no longer waits for a prompt that Auto never shows. Card c_q5zgyxovc0 can now make agent-core
recognise these denials.
