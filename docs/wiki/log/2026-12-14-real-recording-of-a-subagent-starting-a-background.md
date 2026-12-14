## [2026-12-14] ingest | Real recording of a subagent starting a background command

Recorded `tools/fake-claude/fixtures/real-background-subagent.jsonl` from the real CLI 2.1.333 (`--model haiku`)
with the new `subagent` scenario of `tools/fake-claude/record.mjs`. In this run a general-purpose subagent started
`node finish.js` with `run_in_background: true` and Read its output until it ended. The init line's agent list and
output style were trimmed to the clean-setup values the other background fixtures have. Findings, now in
[cli-integration](../pages/cli-integration.md#background-commands): the subagent's Bash call carries the lead's Agent
call as `parent_tool_use_id`. The command's `task_started` / `task_notification` name the subagent's Bash call in
`tool_use_id` and add `owned_by_subagent: true` and `parent_task_id`. `BackgroundCommandTracker` already handled
this shape, so it was not changed. `background.test.ts` now replays the recording instead of re-tagging the lead's
`finish` run.
