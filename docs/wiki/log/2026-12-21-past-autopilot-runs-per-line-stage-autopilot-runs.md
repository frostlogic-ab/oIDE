## [2026-12-21] build | Past Autopilot runs per line stage (autopilot.runs)

`autopilot.runs { range, projectId?, startedBy? }` → `AutopilotRuns` (`packages/protocol/src/autopilot-runs.ts`):
past runs on the Autopilot line, built by `apps/desktop/src/main/services/autopilot-runs.ts` from the `flow_events`
trails and the agents' rows (archived included). Time per stage reuses Usage › Flow's `trails`/`stagesOf`; `stagesOf`
takes an optional `until` for runs that did not merge (Usage never passes it, its numbers unchanged). Steps and edge
counts follow the events (send-backs per step from `sent_back`, older gate rounds under `unknown`). Local only, no
telemetry. Mock in `lib/mock/autopilotRuns.ts`. See [autopilot](../pages/autopilot.md#past-runs).
