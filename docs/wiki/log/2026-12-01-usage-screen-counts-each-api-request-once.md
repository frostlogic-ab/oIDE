## [2026-12-01] build | Usage screen counts each API request once

A user asked whether the Usage screen was broken: 98% cache read across 150+ sessions. The share is
genuine (every request re-reads the whole conversation from the prompt cache), but the totals were
inflated: the CLI writes one `assistant` line per content block, each repeating the message's usage, and
the store, the account meter and telemetry summed every one. A new `UsageLedger` in the CLI driver passes
one usage per message id and, after each `result`, adds the lead's real output (per-message output is only
the count at the start of the message). Tested against `real-subagent.jsonl`, whose totals now match the
CLI's own `modelUsage`. See [screen-usage](../pages/screen-usage.md).
