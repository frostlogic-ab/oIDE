## [2026-12-21] build | Orchestrator hears what happens: batched event notices

Main now tells the orchestrator what happened, so it can tell the person unprompted: an agent finished or failed,
Needs you (a permission, an AskUserQuestion, Auto mode stopped it), the gate Verified work, sent it back or handed it
over, work merged, CI failing on main. A new `oide-notice` (`notice: 'event'`) built by `OrchestratorHeardService`
batches events within 3 s, at most one notice every 20 s while a turn runs or the person talks; Needs you goes at
once. An orchestrator that is not running keeps only the last 20. An idle orchestrator is woken with the notice
(`sendOrHold` alone would hold it until the person's next message). Its contract says to decide whether the event is
worth saying aloud, in one sentence, or reply `NOTHING_TO_SAY`, which is neither shown nor spoken. Settings ›
Orchestrator is a new section with the "Tell me when agents finish or need me" switch; telemetry
`orchestrator_notice`.

Pages: [orchestrator](../pages/orchestrator.md#what-the-orchestrator-hears-mainservicesorchestrator-heardts),
[telemetry](../pages/telemetry.md).
