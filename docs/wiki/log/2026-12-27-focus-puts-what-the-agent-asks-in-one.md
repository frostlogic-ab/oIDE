## [2026-12-27] build | Focus puts what the agent asks in one card above the message field

Focus has one card above the message field that says what the agent waits for, with the answer on it: a permission, plan or
question, an error, or finished work: [screen-focus › The ask card](../pages/screen-focus.md#the-ask-card).

- A permission others ask too can be allowed for all of them there, with the line's own grouping and `allowAll`.
- Work the line may merge can be merged there, through the same confirm and checks as on the line.
- The card claims only what ran: "No checks ran" for skipped checks, "No conflicts with main" only from a fresh prediction.
- A disabled message field says why: queued, or merged.
- After a click the focus goes to the message field. Y and D from elsewhere leave it, so N still goes on.
- The permission form is stacked everywhere it is used and shows a command in full, line breaks included.
- New telemetry: `focus_ask_answered { ask, agents }`.
