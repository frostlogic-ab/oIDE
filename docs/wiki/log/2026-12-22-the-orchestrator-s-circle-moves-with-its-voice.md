## [2026-12-22] build | The orchestrator's circle moves with its voice while it speaks

While the orchestrator speaks, its circle now follows its voice instead of a fixed rhythm: larger and brighter on loud
syllables, small and dim between sentences. Both players already held the samples they schedule, so the new
`lib/voice/speechLevel.ts` works the loudness out in the window (50 ms slices on the audio clock) and one shared timer
reports it while something plays. `setVoice('speaking', level)` keeps it; the voice hosts drop a level that arrives while
the person is listening.

Level 1 is an RMS of 0.125: three Kokoro voices measured 0.09 to 0.12 on loud syllables, so a scale made for
microphone speech would hardly have moved the circle. Size alone was hard to see at 24 px, since the ripple never stops,
so the circle also dims in pauses. With reduced motion it neither scales nor dims. No IPC, nothing stored, no telemetry.

Pages: [orchestrator](../pages/orchestrator.md#the-top-bar-button), [voice-out](../pages/voice-out.md),
[realtime-voice](../pages/realtime-voice.md).
