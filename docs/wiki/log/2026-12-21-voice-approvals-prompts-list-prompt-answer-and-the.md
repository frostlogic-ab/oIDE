## [2026-12-21] build | Voice approvals: prompts_list, prompt_answer and the countdown pill

The orchestrator can now answer the other agents' Needs you prompts for the person: `prompts_list` and
`prompt_answer` (orchestrator only). Deny goes straight through; every Allow and Always waits for a Freefall-style
countdown (`confirmSeconds`) shown as a pill with a ring, Cancel (Esc) and Now. A cancel word ("cancel", "stop",
"wait", "no") on the transcript cancels it in oIDE with no model turn. A cancelled countdown denies the prompt, and with
no window and no voice session it is denied at once (`denied-no-ui`). `CONFIRM_COMMANDS` lists the IPC commands that
need the same countdown when the orchestrator runs them; the orchestrator-parity card applies it in `oide_invoke`.
`orchestrator_confirmation` is now sent.

Pages: [orchestrator](../pages/orchestrator.md#voice-approvals-mainservicesorchestrator-approvalsts),
[mcp-server](../pages/mcp-server.md), [telemetry](../pages/telemetry.md).
