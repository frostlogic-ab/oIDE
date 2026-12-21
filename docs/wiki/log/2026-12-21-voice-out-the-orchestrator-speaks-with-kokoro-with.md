## [2026-12-21] build | Voice out: the orchestrator speaks with Kokoro, with barge-in and Esc-twice stop

The orchestrator now speaks: its new `say { text }` MCP tool for short progress lines, and the first two sentences of
each turn's reply when `speakReplies` is on, in the video export voice and speed picked in Settings › Orchestrator.
Kokoro-82M v1.0 runs through sherpa-onnx (already shipped for voice in) in a long-lived voice helper process; the
155 MB int8 model downloads once from a pinned revision, and oIDE derives the plural, past and -ing forms Kokoro's
lexicon lacks (sherpa-onnx skips unknown words). The window plays each sentence as it is made. Barge-in (speech in a
voice session), "stop" / "cancel", Esc twice within a second and Stop silence it at once; the last three also
interrupt the turn (`orchestrator.interrupt`). A voice request plays a short earcon right away, and approval
countdowns speak their line. Decision: [ADR 0061](../../adr/0061-voice-out-oide-speaks-with-kokoro-through-sherpa.md).

Pages: [voice-out](../pages/voice-out.md) (new), [orchestrator](../pages/orchestrator.md),
[voice-in](../pages/voice-in.md), [video-voices](../pages/video-voices.md), [mcp-server](../pages/mcp-server.md),
[telemetry](../pages/telemetry.md).
