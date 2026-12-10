## [2026-12-10] build | Usage Flow shows Verified to merged and where the wait went

A baseline for the landing queue before batching and the merge off the project folder change it.

- `LandingClock` (`landing-clock.ts`) gives every moment between an agent's first Verified and its merge by the
  queue to one state (waiting, holding by reason, updating, checking, merging, pushing, out) and counts check
  runs; `LocalLandingService.onLanded` reports it once per landing ([landing time](../pages/verification.md#landing-time)).
- Kept on the merge's own `merged` flow event (`flow_events.landing`, migration 12, [storage](../pages/storage.md));
  merges by the Merge button or a pull request have none.
- Usage › Flow: [Verified to merged](../pages/screen-usage.md#verified-to-merged) per project: median, 90th
  percentile, a bar split by state and what took most. Hidden without queue landings.
- `out` is one state more than the card listed: time back with the agent (fixes, conflicts) or waiting for a
  retry is neither waiting behind others nor a hold, and the parts have to add up to the whole.
- Telemetry: `local_landing_time { total, checking, holding }`, duration buckets ([telemetry](../pages/telemetry.md)).
