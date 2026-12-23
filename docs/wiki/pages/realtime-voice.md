# Cloud realtime voice (OpenAI Realtime, Gemini Live)

The orchestrator's optional cloud voice ([ADR 0059](../../adr/0059-an-orchestrator-agent-the-person-talks-to.md)
Decision 10 and its amendment of 2026-12-21): a realtime voice model on the person's own API key that talks with
them at once, while the CLI orchestrator still does the work. It is the one direct call to a vendor's model API oIDE
makes ([constraints](constraints.md)), and it is strictly voice.

Related: [orchestrator](orchestrator.md), [voice in](voice-in.md), [Settings › Orchestrator](screen-settings.md#settings--orchestrator),
[telemetry](telemetry.md).

## What it may do

- It hears the person (the microphone stream of a voice session) and speaks.
- It has exactly one tool, `orchestrator_send { text }` (`REALTIME_SEND_TOOL`), which becomes
  `orchestrator.send(text, 'voice')`. Any other tool name is refused without acting. It never gets oIDE's MCP tools,
  artifacts, files or prompts.
- It receives the orchestrator's replies and its `say` lines (voice out's `VoiceOutService.say` hands them over in a
  cloud mode) as text (prefixed "[From the orchestrator, say this to the person in your own words]") and says them in
  its own words. `relay` takes a line only once the connection is ready; before that, or after it closed, the line is
  said with local voice. A line it took but could not say before the connection closed comes back as
  `speak-locally` (not after Esc: the person asked for quiet). Its instructions are `realtimeVoiceInstructions(...)`
  (`packages/protocol/src/orchestrator.ts`): answer small talk itself, hand anything that needs oIDE to the
  orchestrator in one sentence, never claim something is done before the orchestrator says so.
- **While notifications are paused** ([Do not disturb](desktop-shell.md)) it says nothing: the window gets no `audio` and
  no `speak-locally`, and `relay` takes no reply, so the model has none to say. When a pause starts, `pause()` sends
  `audio-stop` and drops the replies that wait. The connection stays: the person can still talk to it, and its
  `orchestrator_send` still reaches the orchestrator, whose reply shows in the panel. What the model answers itself
  (small talk) is not shown anywhere. The fallback toast still shows.
- **Approvals stay local.** The provider's input transcript (partial and final) goes to
  `ConfirmationService.hear` in main: a cancel word ("cancel", "stop", "wait", "no") cancels a running countdown in
  oIDE, before the model does anything with it. The model cannot answer a prompt.

## Pieces

| Piece | Where | What it does |
|---|---|---|
| Contract | `packages/protocol/src/realtime-voice.ts` | `RealtimeVoiceEvent` (`realtime.event`: `audio` 16-bit PCM base64 at `rate`, `audio-stop`, `connection`, `fallback`, `speak-locally`), `RealtimeFallbackReason` [missing-key, refused, unreachable, dropped], `realtimeVoiceNotice(provider)` (the Settings notice) and `realtimeFallbackMessage` (toast and spoken line). |
| Wire formats | `main/voice/realtime/providers.ts` | One adapter per provider: URL, auth, setup message (instructions, the one tool, voice, input transcription, server voice detection), audio in (OpenAI 24 kHz, resampled from 16 kHz; Gemini 16 kHz), end of input, tool output, text to say, and the provider's messages read as `ready`, `audio`, `input-transcript`, `interrupted`, `tool-call`, `response-started/done`, `refused`, `error`. |
| Service | `main/voice/realtime/realtime-voice.ts` | `RealtimeVoiceService`: one connection at a time; `open` / `audio` / `close` for a voice session, `ask(text)` for the person's words after the wake word, `relay(text)` for the orchestrator's replies and `say` lines (true only when a ready connection took them, so local voice stays quiet), `closeAll()` (Esc twice, Stop, "stop"), `pause()` (notifications paused), `keyChanged(provider)`. The only reader of the key. |
| Voice in | `main/voice/voice-in.ts` | A push or a tap with a cloud voice streams to the provider (not a tap with "When I press again": it is [transcribed here](voice-in.md#hands-free-dictation)); pauses and the no-speech timeouts are still found here (`EnergyVad`). The wake word is spotted on the device in every mode (below). On a fallback the session carries on with local speech-to-text, starting with the audio the provider never got. Quiet in that audio is not speech: when the person has not spoken yet, the session keeps listening for the request up to its usual no-speech limit. |
| Window | `renderer/src/lib/voice/realtimeVoice.ts` | `RealtimeVoicePlayer`: plays `audio` chunks back to back (Web Audio), stops all of them on `audio-stop`, shows the fallback toast, says `speak-locally` lines with an on-device system voice (`speechSynthesis`, `localService` voices only; none: nothing is said), keeps `useRealtimeVoice.active` (connected or playing) and gives the orchestrator button its speaking look and the level its circle moves with (`speechLevel.ts`, shared with [voice out](voice-out.md); a `speak-locally` line gives no samples, so no level). Mounted by `VoicePillHost`. |
| Wiring | `main/services/core.ts`, `main/voice/index.ts`, `main/handlers/orchestrator.ts` | The orchestrator's `reply` events go to `relay` first (sent on with `speak: false` when the cloud voice took them); voice out's `say` goes to `relay` in a cloud mode; `orchestrator.interrupt` (Esc twice, Stop) and a "stop" through `orchestrator.send` call `closeAll`; `orchestrator.setRealtimeKey` calls `keyChanged`. |

## Connection lifetime

The connection opens when a voice session starts (push-to-talk, a tap, or after the wake word), never before.
After the person stops talking it stays only to say the answer: until the model's response is done, the orchestrator
has no turn running and `LINGER_MS` (10 s) pass with nothing new; at the latest `MAX_LINGER_MS` (2 min) after. A new
session while it lingers reuses it. A changed key, model or voice opens a new one. Esc (cancel, while listening) closes
it at once. **Esc twice** anywhere in the window while the cloud voice is connected or playing (voice out's window
handler counts `useRealtimeVoice.active` as busy; the orchestrator panel too), or the panel's Stop, calls
`orchestrator.interrupt`: main closes the connection, the window stops the voice, and the orchestrator's turn ends.

**The wake word** is spotted on the device in every mode. A bare "Hey oIDE" then a pause: what the person says next
streams to the provider as audio. "Hey oIDE, open the board" in one breath: the stretch is transcribed on the device
and only the words after the wake word go to the provider, as text (`ask`); no audio of the wake word leaves the
computer. If the provider is not available, those words go to the orchestrator directly.

**Barge-in** uses the provider's own events: OpenAI `input_audio_buffer.speech_started`, Gemini
`serverContent.interrupted`. Main pushes `audio-stop` and the window drops what it queued.

## The key

- Pasted in Settings › Orchestrator (`orchestrator.setRealtimeKey`), stored with `safeStorage` in the secrets store
  as `voice:<provider>`. Settings and the status read only whether one is stored (`has`).
- Read by `RealtimeVoiceService.readKey` alone. `test/realtime-voice-key.test.ts` fails the build if any other source
  file reads it, or reaches its name in a way that could lead to a read: `secretKeys.realtimeVoice(...)` anywhere but
  inside a `.has(` / `.set(` / `.delete(` call (or the one `.get(`), `secretKeys` aliased or destructured, or the
  `voice:` namespace spelled out in code. It is sent only to its provider: OpenAI in the WebSocket subprotocol `openai-insecure-api-key.<key>` (the
  WHATWG WebSocket in main cannot set an Authorization header), Gemini in the URL's `key=`.
- Never logged: the secrets store's reads feed the log redactor, and the service scrubs the key (and `key=` /
  subprotocol forms) from every provider text it logs. Never in an agent's environment (built from an allow-list),
  never in telemetry. It is a separate key the person enters, never a CLI's credentials (hard rule 3;
  `test/no-credentials.test.ts` still runs).

## Fallback to local voice

| Reason | When | Next sessions |
|---|---|---|
| `missing-key` | No key stored for the chosen provider. | Local until the key changes. |
| `refused` | OpenAI: the handshake fails and a REST probe (`GET /v1/models`) answers 401/403; an `error` event with `invalid_api_key` or a quota code. Gemini: the socket closes with 1008 "API key not valid", or the probe answers 400/401/403. | Local until the key changes. |
| `unreachable` | No connection or no `ready` within `READY_TIMEOUT_MS` (8 s). | Local for `RETRY_AFTER_MS` (1 min). |
| `dropped` | The connection broke while the person was talking. | Local for 1 min. |

Each fallback pushes `realtime.event` `fallback` (a warning toast), and, when someone was talking to it, one
`speak-locally` line ("<provider> is not available, so I'm using local voice."); both are the window's own, never a
line in the orchestrator's conversation. It sends `orchestrator_realtime_fallback { provider, reason }`. If the speech model is not on this computer either, the
session ends with an error that says to download it. What the microphone sends while oIDE checks for the model is held
and follows the audio handed back, in order: a pause in it, or the key let go meanwhile, ends the whole request only
once the session has its speech engine and that audio.

## Tests

`main/voice/realtime/realtime-voice.test.ts` runs the real WebSocket client against a fake provider on localhost
(`fake-realtime-server.fixtures.ts`, RFC 6455 text frames and the REST probe): the only tool offered is
`orchestrator_send` (both providers); its text reaches the orchestrator; another tool name is refused; a spoken "stop"
(OpenAI) and "No, wait" (Gemini) in the input transcript cancel a running countdown; relayed replies and played audio;
barge-in; while notifications are paused no audio, no local line and no relayed reply, while a request still arrives;
a refused key (handshake 401 + probe, and Gemini's 1008 close), a missing key and an unreachable provider fall
back, and through `VoiceInService` the audio is transcribed locally and sent; the key never appears in logs, events,
telemetry or an allow-listed agent env. `renderer/src/lib/voice/realtimeVoice.test.ts` covers playback order, barge-in,
the level while it plays and the toast.

## Manual checklist (a real session with each provider)

Run once per provider (OpenAI Realtime, then Gemini Live) on the desktop app, with the orchestrator on and a project
added. Use a key billed to your own account.

1. Settings › Orchestrator › Voice mode: pick the provider. The notice reads "Your voice and the orchestrator's
   replies are sent to <provider> while you talk. Usage is billed to your key." Paste the key and Save; the field
   shows the stored mask and Remove.
2. Check the log folder: no line holds the key (search for its first 8 characters).
3. Hold push-to-talk and say "Hi, what can you do?". It answers aloud within about a second, without a turn in the
   orchestrator's panel (small talk).
4. Hold push-to-talk and say "Open the board". It says it is handing it over; the orchestrator's panel shows the
   request as a voice turn; the model speaks the orchestrator's reply in its own words and does not claim it is done
   before the reply comes.
5. Ask for a risky action ("merge the login branch"). When the countdown pill shows, say "stop": the pill ends as
   cancelled at once (oIDE matched it, not the model).
6. While it is speaking, talk over it: it stops at once (barge-in).
7. Press Esc twice while it is speaking (the orchestrator idle, the panel closed): the voice stops and the connection
   closes (a network monitor shows the socket closed). Again with the panel open and focused.
8. Stay silent for a minute after a reply: the connection closes on its own (about 10 s after the answer); nothing is
   sent while you are not talking.
9. With the wake word on, say "Hey oIDE, open Settings" in one breath: the request is transcribed on the device and
   only "open Settings" reaches the provider, as text. Say "Hey oIDE", pause, then a request: the request streams as
   audio. Between requests the microphone audio stays on the device.
10. Remove the key, then hold push-to-talk: a toast says "Using local voice: no <provider> API key is saved …", a line
    is spoken with a system voice (not shown in the orchestrator's panel), and the request still reaches the
    orchestrator through on-device speech-to-text.
11. Save a wrong key and try again: the toast says the provider refused the key; local voice takes over.
12. Turn the network off and try again: the toast says the provider could not be reached; local voice takes over.

Model names to check on the provider's side before a release: `gpt-realtime` (OpenAI) and
`gemini-live-2.5-flash-preview` (Gemini; `REALTIME_DEFAULT_MODELS` in `providers.ts`). The person can set another in
Settings › Orchestrator › Model.

## Not yet

- OpenAI's `conversation.item.truncate` after barge-in (so the model knows how much of its answer was heard) is not
  sent.
- `speak-locally` uses a system voice, not Kokoro: voice out refuses lines in a cloud voice mode.
