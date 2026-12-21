## [2026-12-21] build | E2E: Create a design for this brief through the orchestrator, on the fake CLI

`apps/desktop/e2e/orchestrator-design.spec.ts` runs the flow that motivates the orchestrator in the built app: the
request typed (and, in a second test, a WAV fixture through the microphone path), one question answered,
`artifacts_create` → `artifact_agent_start` with the brief → `ui_open`, the brief as the person's message in the design's
Agent panel, one permission allowed through the countdown and one cancelled with "stop", and the `finished` notice.
fake-claude gained the orchestrator's `design-brief` scenario and the design agent's `design-two-prompts`; main gained
an e2e-only scripted transcriber (`OIDE_E2E_STT`, unpackaged builds). The manual checklist for a real run is in
[orchestrator](../pages/orchestrator.md#end-to-end-create-a-design-for-this-brief); also [voice-in](../pages/voice-in.md)
and [testing](../pages/testing.md). Found on the way: the push-to-talk keyboard shortcut throws on a real
`KeyboardEvent` (card c_rw9eiidmcq, not fixed here). No telemetry change: test-only seams, no new product behaviour.
