## [2026-12-11] build | Gate batches use the whole machine: builders and cards of every board feed the planner, slots take turns

The gate batch planner now sees the whole computer ([ADR 0050 amendment](../../adr/0050-gate-batches-check-several-submissions-together-on-one.md)):
builders on a turn per project, the Autopilot cards of every board that may start soon (`AutopilotService.current`), and
the agent slots left for them under Max running (`gateSignals`, new planner input `agentSlots`). Another project's cards
never make a project wait; they lower the slots its own cards can count on.

`ChecksService.pump` gives a free slot to landing batches, then a ready gate batch, then single runs, with projects taking
turns so none starves; a held slot goes to any other run that is ready at the next look. `gatePlan(projectId)` exposes
the planner's last decision for the UI card. No new telemetry: `checks_run.waited_ms` and `gate_batch.size` already say
what the hold costs and buys. See [verification](../pages/verification.md#gate-batch-inputs). Tests: `checks-slots.test.ts`.
