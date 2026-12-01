## [2026-11-30] build | Antigravity subagents, tool labels, quota and turns agy starts itself

The user ran an Antigravity agent and reported three things:
- Its subagents were missing from the Subagents panel.
- Its tool rows read `run_command` instead of the command.
- The usage limit was not in the status bar.

The agent also stayed "running" with "Writing…" after its turn ended.

**What the agent's events and a `session/load` of its session show.** These are real agy 1.5.20 data, now in
`tools/agy-fixtures`:
- **Subagents.** `invoke_subagent {Prompt, Role, TypeName}` returns at once with no output. The subagents run in
  the background, and ACP streams none of their steps.
- **Quota.** A used-up quota is not an error. agy sends a message chunk, "⚠ Individual quota reached … Resets in
  165h17m45s.", and ends the turn with `end_turn`. oIDE had treated that as a normal answer.
- **Turns agy starts itself.** After the prompt's response, agy sent more notices with no prompt open: it woke the
  lead when the subagents reported. Those updates never ended a turn, so the agent stayed "running".

**Changes.**
- **Ending turns.**
  - The prompt's turn ends as its response line is read (`JsonRpcPeer.request` `settled`).
  - Work updates with no prompt open start a turn agy started itself. The driver ends that turn after 5 s quiet, on
    the user's next message, or on Stop.
- **Quota.**
  - The quota notice becomes `rate-limit {resetAt}` plus a 429 `result`, so the agent is rate-limited.
  - Main keeps `CliInfo.rateLimitedUntil` and `planName` (from `_meta.antigravity.tier`).
  - The status bar shows "Antigravity quota used up · resets in …", with the plan's name in the tooltip.
  - Settings › Antigravity shows the plan and the quota.
  - Claude Code's rate-limit notice leaves Antigravity agents out.
- **Subagents.** `SubagentTracker` lists `invoke_subagent` subagents. The driver reports the pending ones done when
  agy wakes the lead.
- **Tool rows.**
  - Labels for agy's tools: "Run <command>" with its exit code, "Read" / "Edit" / "Write <path>" with inline diffs,
    and "Delegate <Role>".
  - Merged `read_file` lines.
  - Permission text for `run_command`, `edit_file` and `write_file`.
  - The `invoke_subagent` telemetry category is `Task`.

**New fixtures.**
- `real-quota.jsonl`.
- `real-load-subagents.jsonl`.
- `real-wake.jsonl`: joined from the two recordings above by `record.mjs --assemble-wake`, in the order oIDE
  received the turn live.

agy reports no usage meters over ACP, so there is no Session / Week meter for it.

Pages: [antigravity](../pages/antigravity.md), [desktop-shell](../pages/desktop-shell.md),
[testing](../pages/testing.md).
