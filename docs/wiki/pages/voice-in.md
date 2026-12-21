# Voice in: on-device speech-to-text

The person talks to the [orchestrator](orchestrator.md): push-to-talk (or an optional wake word) turns speech into
text on this computer, and the text goes to `orchestrator.send(text, 'voice')`. Local is the default voice mode
([ADR 0059](../../adr/0059-an-orchestrator-agent-the-person-talks-to.md) Decision 9); how it is built is
[ADR 0060](../../adr/0060-on-device-speech-to-text-for-the-orchestrator.md). In local mode no audio is stored or sent
anywhere: only the transcript reaches the orchestrator.

Related: [orchestrator](orchestrator.md), [telemetry](telemetry.md#voice-eventsvoicets), [security](security.md),
[packaging](packaging.md), [video-voices](video-voices.md) (voice out uses Kokoro).

## How it fits together

| Piece | Where | What it does |
| --- | --- | --- |
| Microphone | `renderer/src/lib/voice/microphone.ts` | `openMicrophone({ deviceId? })`: `getUserMedia` (audio only), an `AudioContext` at 16 kHz and a `ScriptProcessorNode`; **one stream out** of 16 kHz mono chunks (`onAudio`), a `level`, `close()` that stops every track. The cloud realtime card sends the same stream to its provider. |
| Controller | `renderer/src/lib/voice/voiceIn.ts` | `VoiceInController`: push-to-talk keys, the global shortcut's `toggle`, Esc, the wake word's session, the model prompt; `useVoiceIn` is the view state (state, partial, level, model). `voiceIn.push(down)` for keys, `voiceIn.hold(down)` for the orchestrator button. |
| Pill | `renderer/src/components/orchestrator/VoicePill.tsx` | The line at the bottom of the window: what was heard so far, the model download offer and its progress, "Listening for “Hey oIDE”" while the wake word keeps the microphone open. It also drives the top bar button's listening look and level ring (`useOrchestrator.setVoice`). |
| Voice service | `main/voice/voice-in.ts` | `VoiceInService`: sessions, the voice activity detector, partials, the final decode, `startOnPartial`, the wake word match; sends each utterance **once**. |
| Activity detector | `main/voice/vad.ts` | `EnergyVad`: 30 ms frames, an adaptive noise floor; speech after 90 ms of loud frames, a pause after 900 ms of quiet. Speech starting in a listening session (or "Hey oIDE" heard) calls `speechStarted`: [voice out](voice-out.md)'s barge-in. |
| Engine | `main/voice/sherpa.ts`, `stt-worker.ts`, `stt-engine.ts` | Whisper through `sherpa-onnx-node` in its own utility process (`out/main/stt-worker.js`), one model loaded, stopped after 5 idle minutes. |
| Models | `main/voice/stt-models.ts`, `STT_MODELS` in `packages/protocol/src/voice-in.ts` | Downloads into `<userData>/voice/stt/<model>/` from a pinned Hugging Face revision; each file checked against its SHA-256 and size (`.part` until then). |
| Global shortcut | `main/voice/push-to-talk-shortcut.ts` | Registered only while no oIDE window has focus and the orchestrator is on; each press is a tap. |

## Sessions

`voice.open { trigger }` starts one. Any other session ends without sending (one microphone, one session) and main
sends `closed { reason: 'replaced' }` for it, so the window that owned it, maybe another window, closes its
microphone and does not take the wake word back on its own; every session main ends sends `closed` (`reason: 'ended'`
otherwise), and the window that owns it closes its microphone:

- **`push`**: the shortcut is held. One utterance until it is let go (`voice.close`); pauses inside it do not end it.
- **`toggle`**: the shortcut was tapped (released within 300 ms, `TAP_MS`; the renderer turns the held session into a
  toggle with `voice.tap`). It ends at a pause (900 ms) or at the next press, then main closes the session
  (`voice.event { closed }`) and the microphone closes. A tap that hears no speech for 8 s (`TOGGLE_LISTEN_MS`,
  counted from the tap) ends the same way, so a stray press of the global shortcut in another app (Ctrl+Space is
  many editors' completion key) never leaves the microphone open to send what is said minutes later.
- **`wake`**: Settings › Orchestrator › Wake word on. The microphone stays open; each stretch of speech up to 4 s is
  decoded and kept only when it starts with "Hey oIDE" (`matchWakeWord`: "Hey oIDE", "Hey, O.I.D.E.", "Hey OID",
  "Heyo ID"…). The rest of that stretch, or the next utterance after a bare "Hey oIDE" (within 8 s), is the request;
  it ends at a pause and is sent without the wake word. Nothing of speech without the wake word is shown or kept.
  A push takes over the wake session on the same microphone stream and gives it back when it ends.

Esc drops what a push or toggle heard (`voice.close { cancel: true }`). An utterance is at most 28 s (Whisper hears
30 s). Whisper's noise tags (`[BLANK_AUDIO]`, `(music)`) are removed; an empty result sends nothing.

**Partial transcripts**: while the person speaks, the utterance so far is decoded about every 800 ms of new speech
(skipped while a decode runs) and shown in the pill. **`startOnPartial`** ("start working before I finish
talking"): at the first 300 ms of quiet, the utterance is decoded once more; when the text reads as a complete
request (`isClearlyComplete`: three or more words, ends a sentence, does not end on "and", "the", "um"…) it is sent
at once, before the 900 ms pause, and that utterance is not sent again.

**Approvals**: while a session is open, `ConfirmationService.setVoiceSession(true)` lets approval countdowns show
with no window; every partial goes to `ConfirmationService.hear`, so "cancel" stops a countdown before the utterance
ends ([orchestrator](orchestrator.md#voice-approvals-mainservicesorchestrator-approvalsts)).

## The model

| `sttModel` | Download | Notes |
| --- | --- | --- |
| `whisper-tiny` | 104 MB | Fastest; weakest on names. |
| `whisper-base` (default) | 161 MB | About 0.3 to 0.4 s for a 4 s request on a laptop CPU (2 threads). |
| `whisper-small` | 375 MB | Most accurate; slower on older CPUs. |

Multilingual Whisper (OpenAI, MIT weights), int8 ONNX exports by the sherpa-onnx project
(`csukuangfj/sherpa-onnx-whisper-<size>` on Hugging Face). The language is detected. The first press with no model
offers the download (the pill states the size); `voice.downloadModel` / `voice.cancelDownload`, progress on
`voice.event { model }`. Downloads only: nothing is uploaded.

## Security and privacy

- **Permission**: Electron's media permission is granted to oIDE's own top-level page only, for audio only
  (`main/security/permissions.ts`); the camera, a screen, an artifact preview or an extension panel is refused.
- **CSP**: unchanged on purpose. `getUserMedia` is not a CSP fetch, and the `ScriptProcessorNode` loads no worklet
  script, so neither `blob:` nor another script source had to be allowed.
- **Audio** stays in main's memory for one utterance and is dropped after it; it is never written, logged or sent.
  The engine process gets samples and returns text. Telemetry has no text and no audio.
- **Web mode**: every `voice.*` command answers `unavailable`; `voice.status` says `available: false`.

## IPC (`packages/protocol/src/ipc.ts`, `voice-in.ts`)

| Command | Input → output |
| --- | --- |
| `voice.status` | none → `VoiceStatus { available, model: VoiceModelStatus }` |
| `voice.downloadModel` / `voice.cancelDownload` | none → `VoiceStatus` |
| `voice.open` | `{ trigger: push \| toggle \| wake }` → `{ sessionId }`; `needs_model` before the download (not for a push or tap with a cloud voice, which streams to the provider: [realtime voice](realtime-voice.md)), `unavailable` in web mode |
| `voice.audio` | `{ sessionId, pcm }` (base64 16-bit 16 kHz mono, at most 1 s) → ok |
| `voice.tap` | `{ sessionId }` → ok (a held session becomes a toggle) |
| `voice.close` | `{ sessionId, cancel }` → ok |

Event `voice.event`: `state` (idle, spotting, listening, transcribing), `partial`, `final { text, sent }`,
`speech { speaking }`, `model { status }`, `closed { sessionId, reason: ended | replaced }`, `toggle`, `error`.

## Tests

- `main/voice/voice-in.test.ts` replays WAV fixtures (`main/voice/fixtures/`, speech made with the Windows speech
  synthesizer, padded with 0.5 s of quiet before and 1.5 s after) 100 ms at a time: transcribed and sent once (push),
  toggle ends at the pause, cancel, `startOnPartial` early and not, the wake word with and without it, refusals.
  With `OIDE_STT_MODEL_DIR` pointing at a folder with `<size>-encoder.int8.onnx`, `<size>-decoder.int8.onnx` and
  `<size>-tokens.txt`, it also runs the real engine on the fixture (skipped otherwise: tests never download).
- `renderer/src/lib/voice/voiceIn.test.ts`: push-to-talk start and stop, tap, Esc, the global toggle, and the wake
  word off never opening the microphone between pushes (on: one stream for both).
- `stt-engine.test.ts`: a helper crash fails what was pending and the next request starts a new helper and reloads
  the model; the idle stop; nothing after dispose.
- The always-run fixture test checks the engine gets the fixture's speech sample for sample (the transcriber is
  scripted there); the real Whisper run on the fixture needs `OIDE_STT_MODEL_DIR`, since tests never download a model.
- `apps/desktop/e2e/orchestrator-design.spec.ts` plays `create-a-design.wav` through the window's microphone path in
  the built app (the orchestrator button held) with `OIDE_E2E_STT` (unpackaged builds only, `Platform.scriptedStt`):
  a scripted transcriber (`scriptedTranscriber`, text for speech, '' for quiet) stands in for Whisper and the model
  counts as installed (`SttModelStore` `assumeInstalled`); `scripted-stt.test.ts` covers both
  ([orchestrator](orchestrator.md#end-to-end-create-a-design-for-this-brief)).
- `stt-models.test.ts` (checksums, cancel), `push-to-talk-shortcut.test.ts`, `permissions.test.ts`,
  `packages/protocol/src/voice-in.test.ts` (catalogue, wake word, complete requests).

## Manual checks (real microphone)

Run before a release that touches voice, on Windows and on macOS, from a packaged build (`pnpm dist`) and once from
`pnpm dev`. Turn the orchestrator on in Settings › Orchestrator first.

**Permission prompt**
1. macOS: the first press of Ctrl+Space shows the system prompt "oIDE would like to access the microphone". Allow.
   (Packaged builds need `NSMicrophoneUsageDescription` in the app's Info.plist; check the prompt text names oIDE.)
   Deny once in System Settings › Privacy & Security › Microphone: the pill says oIDE may not use the microphone;
   allow it again and the next press works without restarting.
2. Windows: Settings › Privacy & security › Microphone › "Let desktop apps access your microphone" on. Turn it off:
   the pill shows the permission line; on again works.
3. While recording, the OS shows the microphone in use (macOS orange dot, Windows taskbar mic icon); after release
   (wake word off) it goes away within a second. With the wake word on it stays, and the pill says
   "Listening for “Hey oIDE”".

**Model download**
4. With no model, the first press shows "Voice needs the on-device speech model Whisper base (161 MB, downloaded
   once…)". Download: the progress line counts up to 100%, then the next press records. Cancel mid-way: no
   `.part` file is left in `<userData>/voice/stt/whisper-base/`.
5. Switch `sttModel` to tiny or small: the next press offers that model's download with its own size.
6. Offline: the download fails with a readable line; back online, Download works.

**Latency and behaviour**
7. Hold Ctrl+Space, say "Create a design for this brief", let go: the partial text shows while speaking; the request
   reaches the orchestrator's panel within about a second of letting go (whisper-base). Note the time per model.
8. Tap Ctrl+Space, speak, stop: it sends after the pause and the microphone closes. Tap, then tap again: it sends.
9. Esc while holding: nothing is sent.
10. `startOnPartial` on: a full sentence is sent before the pause ends; "Create a design for the…" then a pause waits.
11. With another app focused, press Ctrl+Space (a tap) and speak: it sends; oIDE's window does not need focus.
12. Wake word on: "Hey oIDE, open the board" sends "open the board"; ordinary talk without it sends nothing and shows
    nothing. Note the CPU use while people talk nearby.
13. Hold the orchestrator button in the top bar: same as holding the shortcut; its ring follows the level.
14. Pick another microphone (`microphoneId`) and unplug it: the pill says no microphone was found.
