## [2026-12-21] build | Cloud realtime voice in front of the orchestrator

The orchestrator's optional cloud realtime voice (OpenAI Realtime, Gemini Live; ADR 0059 Decision 10 and its
2026-12-21 amendment) is built: main's `RealtimeVoiceService` holds one connection while the person talks, offers the
model one tool (`orchestrator_send`), relays the orchestrator's replies to it, matches cancel words on the provider's
input transcript in oIDE, stops the voice on barge-in, and falls back to local voice (toast, spoken line,
`orchestrator_realtime_fallback`) when the key is missing or refused or the provider is unreachable. The wake word stays
on the device. The key is read by that service alone (`test/realtime-voice-key.test.ts`). Tests use a fake WebSocket
provider on localhost. New page [realtime voice](../pages/realtime-voice.md) with a manual checklist per provider;
updated [orchestrator](../pages/orchestrator.md), [voice in](../pages/voice-in.md), [protocol](../pages/protocol.md)
and [telemetry](../pages/telemetry.md) (`orchestrator_voice_mode`, `orchestrator_realtime_fallback`).
