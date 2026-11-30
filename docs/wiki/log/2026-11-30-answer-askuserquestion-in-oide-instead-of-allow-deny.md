## [2026-11-30] build | Answer AskUserQuestion in oIDE instead of Allow/Deny

An agent that asked a multiple-choice question (`AskUserQuestion`, common in plan mode) showed a plain
"wants to use AskUserQuestion" permission prompt. Allow returned the input unchanged, without `answers`,
so the CLI told the model "The user did not answer the questions."

Now the Focus (and artifact Agent panel) prompt shows a question form: options, multi-select, and an
"Other" text field. The answers go back as `updatedInput.answers` keyed by question text; main keeps
only answers to the questions asked (`answeredQuestionInput`, SEC-22 still holds). The Wall tile sends
the user to the agent (Skip and Open only), there is no "Always" for questions, the notification says
"has a question", and `permission_answered` reports `tool: Question`.

Pages: [cli-integration](../pages/cli-integration.md), [mcp-server](../pages/mcp-server.md),
[security](../pages/security.md), [screen-focus](../pages/screen-focus.md),
[screen-wall](../pages/screen-wall.md), [telemetry](../pages/telemetry.md).
