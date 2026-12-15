## [2026-12-15] build | usage.subscriptions: tokens, cache reads and quota burn per hour per subscription

New IPC `usage.subscriptions { range, key?, window? }` → `SubscriptionUsage`: per local day (per week over the last 90
days in the year view) one subscription's tokens and cache reads per active hour, and percentage points of a plan
window burned per active hour, from `usage_samples` (`UsageRepo.hourlyBySubscription`) and `plan_usage_samples`.
Data only, for the Usage screen's "Per subscription" chart. How burn and active hours are worked out:
[screen-usage › Per subscription](../pages/screen-usage.md#per-subscription).
