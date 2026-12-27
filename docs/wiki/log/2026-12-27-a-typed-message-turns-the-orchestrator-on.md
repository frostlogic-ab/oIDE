## [2026-12-27] build | A typed message turns the orchestrator on

Typing a first message started the orchestrator but left its switch in Settings off: the panel offered voice setup and said
"Voice is ready", while push-to-talk did nothing and a restart of oIDE dropped the orchestrator. Now the person's typed
message turns the switch on, and the panel says so once, with a link to Settings. Notices, messages from agents and a late
dictation never do. While the switch is off, voice setup shows no offer, no Retry and no "Voice is ready", and does not say
it aloud. The hint of the switch no longer claims that the top bar button is hidden. New event `orchestrator_turned_on`.
Pages: [orchestrator](../pages/orchestrator.md#the-switch), [voice-in](../pages/voice-in.md#setting-up-voice),
[telemetry](../pages/telemetry.md).
