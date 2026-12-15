## [2026-12-15] build | Usage › Per subscription chart: tokens per hour against quota burn per hour

The Usage screen gets a **Per subscription** card under Tokens per day: one subscription at a time (picker), one plan
window (picker), total tokens/h bars with the cache-read bars in front, and the window's quota burn per hour as a red
line with gaps where there was no reading, all indexed to their range average (100, dashed) on one axis, with reset
ticks, value labels, a legend and a footnote of the averages. New telemetry section `events/usage.ts` with
`usage_subscription_chart` (provider, window kind, range; no ids, labels or numbers).
Pages: [screen-usage](../pages/screen-usage.md#per-subscription), [telemetry](../pages/telemetry.md).
