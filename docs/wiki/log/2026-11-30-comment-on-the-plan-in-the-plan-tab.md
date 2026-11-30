## [2026-11-30] build | Comment on the plan in the Plan tab

User request: when an agent presents a plan, select text in it, add one or more comments, and send them to
the agent together. Focus › Inspector › Plan now does that: select text, Comment, write, repeat; the comments
list under the plan with an optional overall note and **Send N comments**, which sends one `plan-feedback`
`UserMessage` (new in `@oide/protocol`). While the agent waits for plan approval (pending `ExitPlanMode`), the
supervisor denies that prompt with the comments as the reason so the agent keeps planning; otherwise they go
as an ordinary message. The plan-approval prompt gained **Comment on plan**. Drafts are per agent, in memory.
New telemetry event `plan_feedback_sent` (count bucket and `has_note` only). fake-claude has a new
`plan-approval` scenario for the supervisor test.

Pages: [screen-focus](../pages/screen-focus.md#comment-on-the-plan), [telemetry](../pages/telemetry.md).
