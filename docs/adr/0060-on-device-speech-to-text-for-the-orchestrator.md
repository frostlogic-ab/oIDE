# ADR 0060: On-device speech-to-text for the orchestrator with sherpa-onnx

- Status: accepted
- Date: 2026-12-21
- Departs from: the build brief (oIDE ships no models and runs no inference itself; everything model-shaped goes
  through the user's CLI) and ADR 0052 (the Kokoro voice is installed and run by the video agent, never by oIDE).
  Builds on ADR 0059 (the orchestrator; Decision 9, voice is local by default), ADR 0045 (heavy work in a utility
  process), ADR 0011 (telemetry) and ADR 0025 (web mode).

## Context
ADR 0059 lets the person talk to the orchestrator, with on-device speech-to-text as the default: nothing leaves the
computer. Speech-to-text is not something the user's CLI does, and no agent can do it for the window in real time:
oIDE has to run a speech model itself, on the person's CPU, with partial transcripts while they speak and the final
text a moment after they stop.

The choices were Whisper or Parakeet through ONNX Runtime, or a whisper.cpp binary. whisper.cpp publishes no
command-line binary for macOS or Linux, and a binary oIDE downloads and runs is harder to trust than an npm package
pinned in the lockfile. Running ONNX Runtime directly means writing Whisper's feature extraction, decoder loop and
tokenizer in oIDE. sherpa-onnx (k2-fsa, Apache-2.0) does all of that, publishes N-API prebuilds for Windows, macOS
and Linux on npm (`sherpa-onnx-node`, with ONNX Runtime inside, MIT), and loads int8 Whisper exports.

## Decision
1. **Engine.** `sherpa-onnx-node` (pinned, a runtime dependency like `@lydell/node-pty`, unpacked from the asar)
   runs OpenAI's multilingual Whisper (MIT weights), int8 ONNX exports. It runs in its own utility process
   (`out/main/stt-worker.js`, `main/voice/stt-engine.ts`), started on the first utterance and stopped after five idle
   minutes, so a native crash or a long decode never touches main or the window.
2. **Models are downloaded on first use, never bundled.** Settings › Orchestrator › `sttModel` picks tiny (104 MB),
   base (161 MB, the default) or small (375 MB). The first press of push-to-talk offers the download with its size
   stated; each file comes from a pinned Hugging Face revision (`STT_MODELS` in `packages/protocol/src/voice-in.ts`),
   is checked against its SHA-256 and size, and only then takes its name in `<userData>/voice/stt/<model>/`.
3. **Capture in the renderer, recognition in main.** The renderer's microphone module (`lib/voice/microphone.ts`)
   gives one 16 kHz mono stream; voice in streams it to main over IPC (`voice.audio`, base64 16-bit PCM). Main finds
   the speech in it with an energy voice activity detector (`main/voice/vad.ts`), decodes partials while the person
   speaks and the final text at the end, and calls `orchestrator.send(text, 'voice')` once per utterance. The cloud
   realtime card sends the same stream to its provider instead.
4. **No audio is stored or sent anywhere in local mode.** Audio lives in memory for one utterance; only the text goes
   to the window (`voice.event`) and the orchestrator. It is never written to disk, logged or put in telemetry.
5. **Push-to-talk** is the default way in (Ctrl+Space): held, it records until let go; tapped, it listens until a
   pause or the next press; Esc drops what was heard. While no oIDE window has focus, main registers the shortcut as a
   global shortcut, where each press is a tap (a global shortcut gives no key-up).
6. **The wake word is a transcript match, not a separate model.** Off by default. When on, the microphone stays
   open; each stretch of speech up to four seconds is decoded with the same model and kept only when it starts with
   "Hey oIDE" (`matchWakeWord`, forgiving of how Whisper spells it). Nothing of the rest is shown or kept. A separate
   keyword-spotting model would need its own download and custom keyword tokens for a made-up word; the transcript
   match reuses what is installed, at the cost of decoding short speech while the wake word is on.
7. **The microphone permission** is granted to oIDE's own top-level page only, for audio only
   (`security/permissions.ts`). The CSP is unchanged: `getUserMedia` is not a CSP fetch, and the stream is read with a
   `ScriptProcessorNode`, so no worklet script URL or `blob:` source has to be allowed.
8. **Desktop only (web mode too since 2026-12-27, see the amendment).** In web mode every `voice.*` command answers `unavailable` (the window is in another computer's
   browser).
9. **Telemetry** (ADR 0011): `voice_utterance` (trigger, outcome, sent early, a latency bucket) and
   `voice_model_download` (model, outcome). Never text or audio.

## Consequences
- The person can talk to the orchestrator with nothing leaving the computer, on Windows, macOS and Linux, after one
  download of 104 to 375 MB.
- oIDE now ships a native inference engine (about 25 MB per platform) and runs a model itself. That is a new kind of
  dependency to keep up to date, and its licences (sherpa-onnx Apache-2.0, ONNX Runtime MIT, Whisper weights MIT) are
  recorded in `THIRD_PARTY_NOTICES.md`.
- The energy voice activity detector is simple: in a loud room a pause may come late, and a toggled or wake utterance
  then ends at the 28-second cap. Push-to-talk (held) does not depend on it. A model-based detector (Silero) can
  replace it later behind the same `EnergyVad` interface.
- With the wake word on, short speech near the microphone is decoded continuously on the CPU; it is off by default
  and the pill shows when the microphone is open.
- Ctrl+Space also opens completion in the editor; while the orchestrator is on, push-to-talk takes it (the shortcut is
  set in Settings › Orchestrator).

## Amendment 2026-12-27: web mode listens too
Decision 8 said desktop only. Voice in and voice setup now work in web mode (ADR 0025): the microphone is the browser's, and
Whisper runs on the server in the same helper as on the desktop.

- **Where the audio goes.** Over the network to the person's own oIDE server, and nowhere else. It is held in memory until it
  is text and never stored, logged or counted, as in Decision 4. "Nothing leaves this computer" is not true there, so web mode
  never says it: Settings, the download offers and voice setup name the server. With the wake word on, the microphone's audio
  is streamed to the server all the time, and Settings says so beside the switch.
- **In order, or not at all.** Separate HTTP requests can overtake each other, so the page sends one of a session's commands
  at a time and joins the audio that waits. A failed request, an answer that takes over 10 seconds or more than 10 seconds of
  waiting audio ends the session: the person is told, and nothing is sent. Half a request is worse than none. A WebSocket would
  keep the order too, but needs a second authenticated channel through every proxy.
- **A session belongs to its tab** (the open event stream). When the tab closes or its stream drops, the server ends the
  session and drops what it had not sent yet.
- **One microphone per server**, as on the desktop: a press in one tab takes over from another tab, maybe another person's,
  and that tab says so. The wake word listens only in the tab used last, which the server decides.
- **HTTPS.** Browsers give the microphone only to pages on HTTPS or localhost. Elsewhere a press and Settings say so;
  oIDE makes no certificate of its own.
- **Not there**: the shortcut from another app (a page gets no keys without the focus) or inside a preview, and the cloud
  realtime voice (added later the same day: ADR 0059, amendment 2026-12-27).
- **The scripted transcript** of the tests (`OIDE_E2E_STT`) is read by the web server only when it runs from a source checkout
  and listens on loopback.
