# Voice out: the orchestrator speaks with Kokoro

The person listens to the [orchestrator](orchestrator.md) instead of reading it. It speaks with Kokoro, the voices of
[video export](video-voices.md), on this computer (in [web mode](#web-mode) on the server): no cloud text-to-speech, no key, nothing stored or sent to anyone else. Decision:
[ADR 0061](../../adr/0061-voice-out-oide-speaks-with-kokoro-through-sherpa.md) (built on ADR 0059 Decision 9 and the
sherpa-onnx engine of [voice in](voice-in.md), ADR 0060).

Related: [orchestrator](orchestrator.md), [voice-in](voice-in.md), [video-voices](video-voices.md),
[mcp-server](mcp-server.md), [telemetry](telemetry.md#voice-eventsvoicets), [security](security.md).

## What is spoken

- **`say { text }`**: the orchestrator's MCP tool (orchestrator only, pre-allowed: it only speaks) for a short progress
  line mid-turn, at most 300 characters (`SAY_MAX`). Lines are spoken in the order they came, after any still being
  spoken; the call returns at once with `{ spoken: true }`, or `{ spoken: false, reason }` (`no-voice`, `cloud-voice`,
  `needs-model`, `unavailable`, `paused`, `only-ids`). Its contract tells it to use `say` for one line before a long step, never to repeat
  its reply.
- **The final reply of each turn**, cut to its first two sentences (`REPLY_SENTENCES`, `firstSentences`), when
  Settings › Orchestrator › `speakReplies` is on and a `voice` is picked. The whole text stays in the panel. A turn
  for the person (voice or typed) or for one of oIDE's notices is spoken; oIDE's hello and restart turns are not, nor
  a turn that was interrupted, nor a `NOTHING_TO_SAY` reply.
- **Approval countdowns and dialog questions** ([Voice approvals](orchestrator.md#voice-approvals-mainservicesorchestrator-approvalsts)),
  as `say` lines. A countdown speaks the pill's label, or a line of its own (`ConfirmationService.confirm({ spoken })`):
  `cards_approve` names one card by its whole title and says how many for several, while the pill lists every title.
  They are oIDE's own lines (`say(line, 'oide')`): with Speak replies off and no voice model they offer no download. The
  orchestrator's own `say` still does.
- **Never an internal id.** `withoutInternalIds` (`main/voice/kokoro-text.ts`) takes card, column, property, agent and artifact
  ids, bare UUIDs and oIDE's other generated ids out of every line, with the quotes, brackets, "id:" or comma that only
  held them. `say` and `reply` do it first, so the local voice and the `relay` get the same text; `RealtimeVoiceService.relay`
  does it too, because a turn's reply reaches it straight from `services/core.ts`, and so do its `speak-locally` lines. A
  line of nothing but ids is not spoken (`only-ids`). Text without an id is not touched, and the panel shows the reply as written.
- **"Heard you"**: right after a voice request reaches the orchestrator (not a cancel word), the window plays a
  two-note earcon (Web Audio, about 0.2 s), before the model answers.
- In a cloud voice mode the realtime model speaks instead: nothing is spoken here (`cloud-voice`); a `say` line goes to
  the cloud voice while it is connected (`relay`, [realtime voice](realtime-voice.md)).
- **While notifications are paused** ([Do not disturb](desktop-shell.md), the status bar bell) nothing is said aloud:
  `say` answers `paused`, and a reply, the earcon and a reply held for the model download do nothing (none is said
  later), with no download offer. The `paused` dependency (`notificationsPausedUntil` in
  `packages/protocol/src/settings.ts`, the check desktop notifications use) is read at each line, so speech comes back
  by itself when the time is up. Replies stay in the panel, sent with `speak: false`. The check is not in `notSpoken()`:
  `prewarm()` and `check()` still run, so voice setup never says "Voice is ready" without testing the voice.

## How it fits together

| Piece | Where | What it does |
| --- | --- | --- |
| Contract | `packages/protocol/src/voice-out.ts` | `SAY_TOOL`, `SayInput`, `KOKORO_MODEL` (pinned files), `KOKORO_SPEAKER_IDS`, `voiceAccent`, `splitSentences` / `firstSentences`, `ESC_TWICE_MS` (1 s), `VoiceOutEvent`, `VoiceOutStatus`. |
| Service | `main/voice/voice-out.ts` | `VoiceOutService`: the queue (in order), sentence-by-sentence synthesis, `stop(reason)`, `bargeIn()`, `ack()`, `played(id)`, `prewarm()`, `check()` (makes a short piece of audio without playing it; voice setup calls it before "Voice is ready"). |
| Text | `main/voice/kokoro-text.ts` | `speakableText` (no Markdown, code, URLs or paths; numbers as words; "oIDE" and acronyms spelled), `withoutInternalIds` (above) and `lexiconInflections` (below). |
| Engine | `main/voice/kokoro.ts`, `tts-worker.ts`, `tts-engine.ts` | Kokoro through `sherpa-onnx-node`'s `OfflineTts` in its own long-lived utility process (`out/main/tts-worker.js`): loaded once per accent, stopped after 10 idle minutes; a crash fails the line and the next line starts a new helper. On the web server it is a Node child process instead ([web mode](web-mode.md#speech-and-voice-helpers)). Every `generateAsync` call passes `enableExternalBuffer: false`, so the engine copies its samples into a normal buffer. It must stay: Electron's V8 memory cage forbids the external buffer the engine returns by default, and without the option every line fails with only "TTS settlement failed" (plain Node does not show it). |
| Model | `main/voice/tts-model.ts` | `TtsModelStore`: downloads `KOKORO_MODEL` into `<userData>/voice/tts/kokoro-v1/`, each file checked by SHA-256 and size (`fetchPinnedFile`, shared with voice in's models). |
| Player | `renderer/src/lib/voice/voiceOut.ts` | `VoiceOutController`: plays each sentence back to back (Web Audio), `stop` silences at once, Esc twice, the earcon, `voiceOut.played` per line. |
| Level | `renderer/src/lib/voice/speechLevel.ts` | `SpeechLevel`: the loudness (RMS, 0..1) of each 50 ms slice of the scheduled audio, by the audio clock; played slices are dropped. `SpeechLevelReporter`: its timer, shared with the [cloud voice](realtime-voice.md)'s player: the level about every 50 ms while something plays, then 0. Level 1 is an RMS of 0.125, because Kokoro's loud syllables measure 0.09 to 0.12. |
| Pill | `renderer/src/components/orchestrator/VoiceOutPill.tsx` | `VoiceOutHost` (mounted once in `App.tsx`): "Speaking · Esc twice stops · Stop" (on touch without the key), the model download offer and progress, a voice error; all above what a screen has at its lower edge (`--toast-lift`). It also sets the top bar button's speaking look and the level [its circle](orchestrator.md#the-top-bar-button) moves with. |

Main sends `voiceOut.event` to the window the person used last (`emitActive`), so one window plays. Web mode: the next section.

## Web mode

On a server ([web mode](web-mode.md)) replies, `say` lines and countdowns are spoken in the browser. The model is stored and
runs on the server; the audio goes to the browser on the event stream. `voiceAvailability(web)` (`main/voice/index.ts`) gives
`Services.voiceAvailable { out, in, cloud, setup }`, which the services and `handlers/voice.ts` ask: all but `cloud` in web
mode, so voice reads the settings as `voiceMode: 'local'` there. Listening: [voice in › Web mode](voice-in.md#web-mode).

- **One tab per line.** `VoiceOutService` takes `ctx.activeTab()` (`BrowserTab`: one object per open event stream, with `emit`
  and `onGone`, from `server/http.ts`) when a line's first sentence is ready, and sends the whole line there. A line for
  another tab waits until the lines playing elsewhere are done. With no tab open, the line is dropped before anything is made.
- **Every tab** gets `stop` (the tab that plays may no longer be the one used last) and `model` (its progress line).
- **The tab closes or drops**: `onGone` ends its lines (`stopped`), the rest of the one being made is not sent anywhere, and
  the next line goes to the tab that is used last by then. The tab itself falls silent when its stream drops
  (`onWebConnectionChange` in `VoiceOutHost`), because a stop could not reach it. A tab that never answers `voiceOut.played` (a
  sleeping laptop) holds another tab's line until its audio must be over plus `TAB_GRACE_MS` (5 s).
- **Autoplay** (`browserAudioOut` in `lib/voice/voiceOut.ts`; the desktop keeps `webAudioOut`). A browser keeps an
  `AudioContext` suspended until a click or key press in the page, so the first one starts it, and any later one starts it
  again if the browser suspended it. `output()` is `ready`, `starting` (for at most `OUTPUT_WAIT_MS`, 1.5 s: audio waits) or
  `blocked`. A blocked line is dropped, the rest of it too, and `voiceOut.played` goes out at its end, so it never counts as
  speaking and nothing old plays later. The pill says "Your browser blocked the orchestrator's voice. Click or press a key on
  this page to turn sound on for its next reply." (on touch "Tap this page …"), with **Read the reply** (opens the panel) and Dismiss; it goes away
  when sound is on. An output suspended in the middle of a line is handled the same way.
- **Esc twice** works in the tab that plays, and in any tab while the turn runs. The bell, the panel's Stop and the pill's
  Stop reach every tab.
- **Settings › Orchestrator** shows Speaking with "Voice model on the server" and its download; there is no setup offer.

## The model

Kokoro-82M v1.0 (hexgrad, Apache-2.0) as sherpa-onnx's int8 export `csukuangfj/kokoro-int8-multi-lang-v1_0`
(Apache-2.0), pinned to revision `57adb37f…`: `model.int8.onnx` (114 MB), `voices.bin` (28 MB, 54 voices),
`tokens.txt`, `lexicon-us-en.txt` and `lexicon-gb-en.txt` (6 MB each): about 155 MB, downloaded once on the person's
click: with the speech model by the one voice setup offer when the orchestrator is turned on
([voice in › Setting up voice](voice-in.md#setting-up-voice)) or by Set up voice in [first-run setup](setup.md#voice), from Settings › Orchestrator › Voice model on this computer
(Download, Remove), or by the offer on the first line that could not be spoken.
**One offer at a time**: while the orchestrator's panel is open and has the setup offer, the pill's own is dropped
(`usePanelOffersVoice`), also while the panel holds the setup offer back for the keyboard or a prompt. The next line that
cannot be spoken without it offers again; not in the window where the person chose "I'd rather type" in setup. A reply that comes while it downloads
is not offered again: it is held and its first two sentences are spoken once the model is in, unless a newer turn
started (`turnStarted`, from the orchestrator service) or speech was stopped. A `say` line meanwhile is not spoken. The catalogue voices map to the model's own `speaker2id` (`af_heart` 3, `af_bella` 2, `af_nicole` 6,
`am_michael` 16, `am_fenrir` 14, `am_puck` 18, `bf_emma` 21, `bf_isabella` 22, `bm_george` 26, `bm_fable` 25). An
American voice reads with the US lexicon, a British one with the GB lexicon.

**Inflections.** sherpa-onnx 2.x reads English through these lexicons only (no espeak-ng) and skips a word they lack.
They have base forms but not every inflection ("create", not "created"; "agent", not "agents"). At load the helper
writes `oide-inflections-v1-<accent>-en.txt` once next to the model (about 600,000 entries, 20 MB, under a second):
the plural, possessive, past and -ing forms of every base word that the lexicon lacks, with misaki's own suffix rules
(`sSuffix`, `edSuffix`, `ingSuffix`: "created" → `k ɹ i ˈ A ɾ ᵻ d`). Load takes about 3 s with it (1.7 s without),
once per helper. Words still unknown (new names) are skipped.

Measured 2026-12-21 on a laptop CPU (2 threads): "On it." in 0.8 s; a two-sentence reply (6 s of speech) in about
4.7 s, so the first sentence starts after about 1 s and the next is ready before it ends.

## Stopping

| How | What stops |
| --- | --- |
| **Barge-in**: voice activity in a voice session (`VoiceInService` `speechStarted`: speech in a push or toggle session, or "Hey oIDE" heard in a wake session) | Speech, at once (`stop { reason: 'barge-in' }`); the new utterance is heard as usual. |
| A spoken **"stop"** or **"cancel"** (`isOrchestratorInterrupt`) | Speech, and the running turn (as before). Said while nothing runs, it only silences. |
| **Esc twice** within a second (`ESC_TWICE_MS`), in the window while it works or speaks | Speech at once in the window, then `orchestrator.interrupt { by: 'esc' }`: main stops speech, drops its queued lines and, while a turn runs, interrupts it (idle, it only stops speaking). The first Esc still does its usual job. An Esc something already handled (`defaultPrevented`), or pressed in an editor, a terminal, a dialog or a menu (`escapeCounts`), does not count and starts the pair over, so closing a menu then a dialog never interrupts the turn. The orchestrator panel counts its own presses. |
| **Stop** (the panel's, or the speaking pill's) | The panel's: speech and the turn (`orchestrator.interrupt { by: 'button' }`). The pill's: speech only (`voiceOut.stop`). |
| **Pausing notifications** (the bell; `services/core.ts` on a settings change with a new end time) | Speech, at once (`stop { reason: 'paused' }`), and the [cloud voice](realtime-voice.md) (`pause()`). The running turn goes on. |

A stop drops every waiting line and the one being made; audio made after the stop is never sent.

## When a line fails

The pill says "The voice could not speak. Replies are still shown in the orchestrator's panel." with Dismiss: a fixed
text (`VOICE_FAILED_MESSAGE`), never the engine's own. It is sent for the first failed line only; later failures stay
quiet until a line has been synthesized to its end, and a failure after that is shown again. Every failed line is still
logged with the engine's reason (`voice line failed`) and tracked (`voice_out_line`, outcome `failed`). A line that
fails after a stop says and logs nothing.

A line that fails after its first sentence gets no `last` audio, so main sends `end { id }`: the window answers
`voiceOut.played` when that line's last queued sentence ends, or at once if none is left. Until then the line counts as
speaking, so a barge-in or Stop still silences it. It is tracked once, as `failed`, never again as played or stopped.

## IPC

| Command / event | Input → output |
| --- | --- |
| `voiceOut.status` | none → `VoiceOutStatus { available, model, speaking }` |
| `voiceOut.downloadModel` | `{ source?: settings \| prompt }` (telemetry) → `VoiceOutStatus` (progress on `voiceOut.event { model }`) |
| `voiceOut.cancelDownload` / `voiceOut.removeModel` | none → `VoiceOutStatus` |
| `voiceOut.played` | `{ id }` → ok: the window played the line to its end (or all it got of a line that failed) |
| `voiceOut.stop` | none → ok: stop speaking (the turn goes on) |
| `orchestrator.interrupt` | `{ by: 'esc' \| 'button' }` → ok: stop speaking and interrupt the running turn (never starts it) |
| `voiceOut.event` (push, to the window used last) | `audio { id, pcm, sampleRate, last }` per sentence, `end { id }` (the line failed after its first sentence: no more audio), `stop { reason }`, `ack`, `model { status }`, `needs-model { status }`, `error { message }` |

[Web mode](#web-mode): all of them work; `audio` and `end` go to the line's own tab, `stop` and `model` to every tab.
`orchestrator.interrupt` ends the running turn there too ([orchestrator](orchestrator.md#web-mode)).

## Tests

- `main/voice/voice-out.test.ts`: `say` queues lines in order (a slow line does not let a later one overtake it),
  sentence by sentence; the voice, speed and accent; barge-in stops playback (the stop goes out, waiting lines are
  dropped, late audio is not sent); a line after a stop; a reply cut to two sentences; **`speakReplies` off speaks only
  `say` lines**; no voice or a cloud voice; the model offer (none for a countdown's line with `speakReplies` off); Markdown read as speech; the earcon; **a reply during the
  Kokoro download is spoken when it ends, not after a newer turn or a stop**, with no offer meanwhile; **lines that fail show one plain message**
  (again only after a line that was spoken), each logged with the engine's reason and tracked; nothing after a stop; a line that
  fails after its first sentence ends in the window, stays stoppable while that plays, and is tracked once;
  `check` rejects when synthesis throws or gives no samples, and never sends an event or tracks a line.
  **While notifications are paused** nothing is sent, the next line is spoken once the end time passes, a reply held for
  the download is dropped, and `check` still makes audio.
  **Web mode**: a whole line in one tab, a line for another tab waits, a stop drops it, closing the tab during a reply
  frees the next line, a tab that never answers, no tab open.
- `main/handlers/voice.test.ts`: in web mode `voiceOut.*`, `voice.*` and `voiceSetup.*` work, `voice.open` only from a
  connected tab; where voice in does not run they answer `unavailable` except their status. `server/http.test.ts`: `activeTab()` keeps reaching its own tab and says once when it is gone.
- `main/voice/voice-in.test.ts`: barge-in end to end: a recorded WAV streamed while it speaks stops its voice, and the
  utterance is still sent.
- `main/services/orchestrator.test.ts` (fake CLI): the final reply of a person's turn is spoken (never the hello) and a
  voice request is acked; "stop" stops speech and the turn; **Esc twice (`interruptTurn`) interrupts the turn**.
- `renderer/src/lib/voice/voiceOut.test.ts`: sentences back to back and `voiceOut.played`, also for a line that ends early (`end`);
  stop silences at once;
  Esc twice within a second interrupts (once, not on a slow pair, a repeat or while idle); Escs that belong to an
  editor, terminal, dialog or menu do not count and break a pair; the earcon; the level while it plays, and 0 with no timer left after the
  end or a stop. With a suspended fake `AudioContext`: blocked says so
  and drops the line, the next one plays after a click, a slow output, an output suspended mid-line. `speechLevel.test.ts`: loud and quiet slices, gaps, back to back, `clear`, played slices dropped.
- `components/frame/OrchestratorButton.test.tsx`: the panel's Stop and Esc twice send `orchestrator.interrupt`, also
  when the orchestrator is idle and only speaking (the window is silenced first, main still drops its lines).
- `packages/mcp-server/src/say.test.ts`: `say` is listed for the orchestrator only, passes lines in order, refuses
  other agents and bad input. `packages/protocol/src/voice-out.test.ts`: speaker ids, pinned files, sentences.
- `main/voice/kokoro-text.test.ts` (inflections, speakable text, internal ids), `tts-engine.test.ts` (one load, a crash restarts and
  reloads; the same with the real `tts-worker.ts` in a Node child process and a fake engine: samples arrive byte for byte,
  none is left after dispose). `kokoro.test.ts` runs the real engine when `OIDE_TTS_MODEL_DIR` points at the model's files (skipped
  otherwise: tests never download). It runs in plain Node, which does not show what only Electron forbids.
- `apps/desktop/e2e/voice-engine.spec.ts`: the real engine in Electron. It starts the built `out/main/tts-worker.js` in a
  `utilityProcess` of the launched app, sends `load` and `synthesize`, and expects 24 kHz samples of a spoken length that
  are not silent. Also skipped without `OIDE_TTS_MODEL_DIR`. `node tools/voice-check/run.mjs` fetches the model and runs
  it, and fails when it was skipped; every release does this on Windows, macOS and Linux before packaging
  ([release-pipeline](release-pipeline.md#the-voice-check)). `tools/voice-check/test/run.test.ts` covers its skip and
  checksum rules.
- `apps/desktop/e2e/voice-pause.spec.ts`: in the app, with the real model and the fake CLI (muted): a pause from the bell
  while it speaks stops it at once, the reply stays in the panel, a reply during the pause makes no audio, and after
  Resume the next one is spoken; then the same by asking the orchestrator (`notifications.pause`, `notifications.resume`):
  the bell follows, the reply to the pause makes no audio and the reply to the resume does. Also skipped without `OIDE_TTS_MODEL_DIR`.
- `test/video-voices.test.ts` still fails if any source imports kokoro-js, transformers.js or ONNX Runtime.

## Manual checks

From `pnpm dev` and a packaged build, the orchestrator on, a voice picked:
1. Ask something by voice: the earcon plays at once; the reply's first two sentences are spoken; the panel shows all.
   With no model yet, the pill offers the Kokoro voice (155 MB); Download, then ask again.
2. Ask for a design: a `say` line ("Creating the design now.") plays while it works, before the reply.
3. Hold push-to-talk while it speaks: it goes quiet at once and the new request is sent.
4. Say "stop" while it speaks and works: both stop. Esc, Esc while it speaks: it stops, and the turn ends.
5. Switch to a British voice and a faster pace: the next line uses them.
6. Turn Speak replies off: replies are silent, `say` lines still speak.
7. Fresh user data, the whole setup in one step: [voice in › Manual checks](voice-in.md#manual-checks-real-microphone)
   7a to 7f (turn it on, Set up, type during the download, then talk once it is ready and hear the reply). Ask
   something that gets a spoken reply while only the speech model is in: the reply is spoken when Kokoro finishes.
