## [2026-12-23] build | The orchestrator's session is renewed by itself when large or cold

oIDE gives the orchestrator a fresh CLI session between two turns when its context is above 100,000 tokens or was idle for
an hour ([orchestrator](../pages/orchestrator.md#renewing-the-session-mainservicesorchestrator-contextts),
[ADR 0066](../../adr/0066-renew-the-orchestrator-s-session-with-a-note.md)). The next message, the person's or an event
notice, starts with the handover note, once. The person sees one thread and nothing else. Main now also knows when the
person is talking (`setTalking`): the notices that should wait for it were never told. New telemetry event:
`orchestrator_session_renewed` ([telemetry](../pages/telemetry.md)).
