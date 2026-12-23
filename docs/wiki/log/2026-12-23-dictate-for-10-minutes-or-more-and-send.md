## [2026-12-23] build | Dictate for 10 minutes or more and send it as one message

A push or a tap longer than Whisper hears at once (28 s) is now cut into pieces, at a quiet moment when there is one, and
sent as one message; before, each 28 s went out on its own and the words after the cut were lost. Pieces are transcribed
while the person goes on talking and their audio is dropped then. New setting "When I tap to talk, send" (`tapSend`): with
"When I press again" neither a pause nor `startOnPartial` sends, and listening stops by itself after 2 minutes without
speech or 15 minutes in all. With a cloud voice such a tap is transcribed on this computer: main keeps the audio of a key
press until it knows whether it is a hold (`voice.hold`, new) or a tap. The orchestrator service no longer cuts long text.

Found on the way with the real model: Whisper (small) writes the very same clip, repeated in one piece, only once, so a test
of long speech needs different sentences. Pauses of up to 4 s inside a piece did not stop it.

Telemetry: the setting's key, and a coarse `length` bucket on `voice_utterance`.

Pages: [voice in](../pages/voice-in.md), [orchestrator](../pages/orchestrator.md), [settings](../pages/screen-settings.md),
[telemetry](../pages/telemetry.md), [realtime voice](../pages/realtime-voice.md).
