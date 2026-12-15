## [2026-12-15] build | Store keeps a history of plan-usage readings per subscription

Migration 17 adds `plan_usage_samples` (ts, subscription, window, utilization, resets_at) and `PlanUsageRepo`
(`store.planUsage`: `add`, which skips a repeat of the last reading within 10 minutes; `since`; `deleteOlderThan`).
`AccountsService` writes Claude Code readings that carry a utilization (`claude:<account>`), the agents service writes
Codex readings (`codex`); Antigravity reports none. Start-up housekeeping (`compactStoreHistory`) drops readings older
than 90 days. Groundwork for a Usage chart of quota burn per hour; no UI yet. No telemetry: the readings stay local.
Pages: [storage](../pages/storage.md), [claude-accounts](../pages/claude-accounts.md).
