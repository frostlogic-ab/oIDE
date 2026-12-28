## [2026-12-28] build | Spoken approvals without ids or cut titles

Approving 20 cards read the pill's label aloud, which cuts every title to a few letters so that all fit: it sounded like
codes. A countdown can now have a spoken line of its own (`ConfirmationService.confirm({ spoken })`). `cards_approve` says
one card by its whole title and several by their count, and still says when triage sent cards back; the pill lists every
title as before (ADR 0037). The answer's `say` and reasons call a deleted card "a card that is no longer on the board".

As a safety net `withoutInternalIds` takes oIDE's own ids out of everything on its way to the local or the cloud voice.
The panel shows replies as written. No telemetry change: `orchestrator_confirmation` and `voice_out_line` already cover it.

Pages: [voice-out](../pages/voice-out.md), [orchestrator](../pages/orchestrator.md), [realtime-voice](../pages/realtime-voice.md).
