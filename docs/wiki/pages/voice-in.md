# Voice in: on-device speech-to-text

The person talks to the [orchestrator](orchestrator.md): push-to-talk (or an optional wake word) turns speech into
text on this computer, and the text goes to `orchestrator.send(text, 'voice')`. Local is the default voice mode
([ADR 0059](../../adr/0059-an-orchestrator-agent-the-person-talks-to.md) Decision 9); how it is built is
[ADR 0060](../../adr/0060-on-device-speech-to-text-for-the-orchestrator.md). In local mode no audio is stored or sent
anywhere: only the transcript reaches the orchestrator. In [web mode](#web-mode) the microphone is the browser's and the
speech becomes text on the oIDE server.

Related: [orchestrator](orchestrator.md), [telemetry](telemetry.md#voice-eventsvoicets), [security](security.md),
[packaging](packaging.md), [video-voices](video-voices.md) (voice out uses Kokoro).

## How it fits together

| Piece | Where | What it does |
| --- | --- | --- |
| Microphone | `renderer/src/lib/voice/microphone.ts` | `openMicrophone({ deviceId? })`: `getUserMedia` (audio only), an `AudioContext` at 16 kHz (the default rate and `resample` where the browser refuses that, as Firefox can) and a `ScriptProcessorNode`; **one stream out** of 16 kHz mono chunks (`onAudio`), a `level`, `onEnded` (the device went away), `close()` that stops every track, as a failed opening does; a suspended or interrupted `AudioContext` is resumed. `prepareAudio` makes that context in the press itself in web mode ([on an iPhone](#on-an-iphone)). The cloud realtime card sends the same stream to its provider. |
| Which microphone | `renderer/src/lib/voice/chooseMicrophone.ts` | `chooseMicrophone` (pure) picks the device from the saved id and name; `openChosenMicrophone` opens it, or a connected one once ([below](#which-microphone)). Settings uses the same function. |
| Controller | `renderer/src/lib/voice/voiceIn.ts` | `VoiceInController`: push-to-talk keys, the global shortcut's `toggle`, Esc, the wake word's session, the model prompt; `useVoiceIn` is the view state (state, partial, level, model). `voiceIn.push(down)` for keys, `voiceIn.hold(down)` for the orchestrator button, `voiceIn.tap()` for the microphone button, `send()` and `cancel()` for the pill's buttons. |
| Microphone button | `renderer/src/components/orchestrator/MicButton.tsx` | Talk with one press, no hold and no key: [the microphone button](#the-microphone-button). |
| Pill | `renderer/src/components/orchestrator/VoicePill.tsx` | The line at the bottom of the window, above what a screen has at its lower edge (`--toast-lift`): "Opening the microphone…" with Cancel, what was heard so far with Send and Cancel (on a phone its last two lines, the buttons under them), why a press does not listen, the model download offer and its progress, "Listening for “Hey oIDE”" while the wake word keeps the microphone open. It also drives the top bar button's listening look and level ring (`useOrchestrator.setVoice`). |
| Voice service | `main/voice/voice-in.ts` | `VoiceInService`: sessions, the voice activity detector, partials, the pieces of a long message ([below](#long-messages)), `startOnPartial`, the wake word match; sends each utterance **once**. |
| Activity detector | `main/voice/vad.ts` | `EnergyVad`: 30 ms frames, an adaptive noise floor; speech after 90 ms of loud frames, how long it has been quiet since (a pause is 900 ms, or the person's choice after a tap: [pause before sending](#pause-before-sending)). Speech starting in a listening session (or "Hey oIDE" heard) calls `speechStarted`: [voice out](voice-out.md)'s barge-in. |
| Engine | `main/voice/sherpa.ts`, `stt-worker.ts`, `stt-engine.ts` | Whisper through `sherpa-onnx-node` in its own utility process (`out/main/stt-worker.js`), one model loaded, stopped after 5 idle minutes. On the web server it is a Node child process instead ([web mode](web-mode.md#speech-and-voice-helpers)). |
| Models | `main/voice/stt-models.ts`, `STT_MODELS` in `packages/protocol/src/voice-in.ts` | Downloads into `<userData>/voice/stt/<model>/` from a pinned Hugging Face revision; each file checked against its SHA-256 and size (`.part` until then). |
| Global shortcut | `main/voice/push-to-talk-shortcut.ts` | Registered only while no oIDE window has focus and the orchestrator is on; each press is a tap. Another app may hold it ([below](#from-another-app)); `renderer/src/lib/voice/shortcutStatus.ts` shows that. |
| Outcomes | `main/voice/push-to-talk-outcome.ts` | `PushToTalkOutcomes`: one log line and one telemetry event per press, and the desktop notification for a press in another app ([below](#what-came-of-a-press)). |
| Keys in an iframe | `main/voice/push-to-talk-frame.ts` | `PushToTalkFrame`, one per window: the shortcut and Esc while a design preview or an extension panel has the focus ([below](#focus-in-a-preview-or-a-panel)). |

## Sessions

`voice.open { trigger }` starts one. Any other session ends without sending (one microphone, one session) and main
sends `closed { reason: 'replaced' }` for it, so the window that owned it, maybe another window, closes its
microphone and does not take the wake word back on its own; every session main ends sends `closed` (`reason: 'ended'`
otherwise), and the window that owns it closes its microphone:

- **`push`**: the shortcut is held. One utterance until it is let go (`voice.close`); pauses inside it do not end it.
- **`toggle`**: the shortcut was tapped (released within 300 ms, `TAP_MS`; the renderer turns the held session into a
  toggle with `voice.tap`). It ends at a pause (900 ms unless changed: [pause before sending](#pause-before-sending)) or at the next press, then main closes the session
  (`voice.event { closed }`) and the microphone closes. With "When I press again" a pause does not end it
  ([hands-free dictation](#hands-free-dictation)). A tap that hears no speech for 8 s (`TOGGLE_LISTEN_MS`,
  counted from the tap) ends the same way, so a stray press of the global shortcut in another app (Ctrl+Space is
  many editors' completion key) never leaves the microphone open to send what is said minutes later.
- **`wake`**: Settings › Orchestrator › Wake word on. The microphone stays open; each stretch of speech up to 4 s is
  decoded and kept only when it starts with "Hey oIDE" (`matchWakeWord`: "Hey oIDE", "Hey, O.I.D.E.", "Hey OID",
  "Heyo ID"…). The rest of that stretch, or the next utterance after a bare "Hey oIDE" (within 8 s), is the request;
  it ends at a pause and is sent without the wake word. Nothing of speech without the wake word is shown or kept.
  A bare "Hey oIDE" is often matched before its pause has passed; when the utterance then ends with only the wake word
  in it, the session listens for the request (`awaitRequest`) just as when it is matched at the pause. Speech that
  starts while the wake word is still being transcribed is kept. An utterance after it with no words (a cough, noise)
  goes back to waiting for the wake word.
  A push takes over the wake session on the same microphone stream and gives it back when it ends.
  At launch it starts once both the settings and the model's status (`voice.status`) are known, whichever comes last.

**A press while the last request is being transcribed** starts the next one (the shortcut and the global `toggle`): the
wait can be long when the engine has stopped after 5 idle minutes and must load its model again. The controller
remembers main's `transcribing` state for its session and closes that session without `cancel`; main has the
utterance's audio already, so the earlier request is still sent once, before the new one. Events of the earlier session
that arrive late do not touch the new session, its microphone or its text so far, also before `voice.open` has
answered; the earlier `final` still counts as the last sent request. While a session listens, a press ends and sends it
as before. A cloud voice reports no `transcribing`, so there a press during the provider's turn is unchanged.

Esc drops what a push or toggle heard (`voice.close { cancel: true }`), also while it is still transcribed after the key
was let go. A request after the wake word is at most 28 s (Whisper hears 30 s); a push or a tap can be longer
([long messages](#long-messages)). Whisper's noise tags (`[BLANK_AUDIO]`, `(music)`) are removed; an empty result sends nothing.

### The microphone button

"Talk to the orchestrator" (`MicButton`), for a phone, which has no shortcut: left of the orchestrator's button in the top
bar on touch devices (`useTouch`, [phone](phone.md)), on every screen, and in the orchestrator panel's message row
everywhere. It is not there where voice is not available (`useVoiceAvailable`). For a finger it is 44 × 44 px.

- **One press listens** (`VoiceInController.tap`, a `toggle` session, source `button`). A pause sends it, or with "When I press
  again" only the next press, as for a tapped shortcut.
- **While it listens the button is a filled Stop, "Stop and send"**; while the microphone opens it is dashed and a press gives up.
  `useVoiceIn.pressed` tells what a press started from the wake word's request, which these buttons do not act on.
- **The line has Send and Cancel** (Cancel alone while the microphone opens and while the words are worked out). Send never starts
  to listen, also when the request just ended at a pause. Both show at once (`transcribing`, `idle`), before the server answers.
  The buttons stand outside the line's `role="status"`, which is one element from "Opening the microphone…" to the end: a screen
  reader hears each change, and not the buttons again with every word.
- **On a touch device the line names no key.** The lines for a missing switch or model (`off`, `needs-model`, `not-set-up`) have
  Open Settings, which goes to Settings › Orchestrator; the first press with no model still gets the offer with Download.
- **Leaving the page on a touch device** (another app, a locked phone: `visibilitychange`) closes the microphone at once
  (`leave`). What was being said is dropped, and on return the line says so (`LEFT_THE_PAGE`). A request that had already ended at
  its pause is still sent. The wake word stops too, says nothing, and listens again on return (`comeBack`).
- The project switcher, the title and each screen's own buttons in the top bar shrink and scroll in a narrow window, so the button stays in
  view from 360 px.

#### On an iPhone

Safari starts an `AudioContext` only while a press is handled or while the page already records, and the permission question comes
between the press and the stream. In web mode the context is therefore made in the press, before `getUserMedia`
(`prepareAudio`, `VoiceInDeps.prepareAudio`), and handed to the microphone that opens; when none opens, it is closed. With a
microphone chosen in Settings the devices are listed first, which does not change that. **Not tried on a real iPhone or Android phone** (2026-12-27): only
in Chromium with a phone's window and touch. The [manual checks](#on-a-phone) say what to look at.

### Long messages

A push or a tap with the local voice can last up to 15 minutes (`VOICE_MESSAGE_MAX_MS`) and is sent as **one** message.
Whisper hears at most 30 s at once, so main keeps two things apart: a **piece** (what Whisper gets, at most 28 s,
`VOICE_UTTERANCE_MAX_MS`) and the **message** (`Message` in `voice-in.ts`: the text of its pieces).

- **The cut** (`VoiceInService.cut`): once a piece would pass 28 s, it ends in the middle of the longest quiet of its last
  10 s (`CUT_WINDOW_MS`; at least 200 ms, `CUT_QUIET_MS`), or at 28 s when there is none. The next piece starts with the
  very next sample, so nothing is lost or heard twice. A cut in the middle of a word can still garble that word.
- **While the person goes on talking** each finished piece is transcribed, in order, and its audio dropped; only its text is
  kept. The state stays `listening`; it is `transcribing` only after the end, for the last piece.
- **Only quiet**: a piece in which the activity detector heard no speech is not transcribed. Whisper writes words for silence
  ("Thank you.").
- **A piece that fails** is tried once more. If that fails too, the message says `[a part here could not be transcribed]`
  (`VOICE_GAP_MARK`) in its place, the pill says so (`voice.event { notice: 'gap' }`), and the rest is sent. When nothing
  at all could be transcribed, nothing is sent and the pill shows the error. A failed partial ends nothing: the
  same audio is transcribed again with its piece. Only an engine that does not load ends the session.
- **The pill** shows the last words heard (`lastWords`) and, from 30 s on, the time since the person began, pauses included
  (`voice.event { spoken }`, once a second).
- **At 15 minutes** listening stops, held or tapped; what was heard is sent and the pill says why (`notice: 'length'`).
- **Length of the text**: 15 minutes is about 13,000 to 23,000 characters, which can pass `ORCHESTRATOR_SEND_MAX` (20,000, what
  one `orchestrator.send` over IPC takes). Main's own `OrchestratorService.send` takes it whole and never cuts
  ([orchestrator](orchestrator.md)).

### Hands-free dictation

Settings › Orchestrator › Listening › **When I tap to talk, send** (`tapSend`): `pause` ("When I pause", the default) or
`press` ("When I press again"). With `press`, a tapped session (`Session.handsFree`, fixed when it is tapped; also the
global shortcut's `toggle`) ends only with the next press. Neither a pause nor `startOnPartial` sends it, and the pill says
"Ctrl Space sends · Esc cancels". Holding the key still sends on release, and the wake word still sends at a pause.

- **It never stays open.** 2 minutes without speech (`VOICE_DICTATION_QUIET_MS`) or 15 minutes in all end it: what was heard is
  sent once and the pill says why (`notice: 'quiet'` or `'length'`, `VOICE_NOTICE_LINES`; the line stays 10 s after it
  stopped). A tap with no speech at all still ends after 8 s.
- **With a cloud voice** it is transcribed on this computer and goes straight to the orchestrator: the provider's
  server would answer at a pause. A key press opens as `push` and is a tap only when it is let go within 300 ms, so with
  `press` main keeps the audio (`Session.undecided`) until it knows: `voice.tap` makes it a dictation and nothing is ever
  streamed; `voice.hold` (sent by the window once the key is down for 300 ms), or letting go, streams it from its first sample.
- **Without the speech model** such a tap is refused with `needs_model` (by `voice.tap`, or by `voice.open` for the global
  shortcut), and the pill offers the download. Settings shows Spoken language, Speech model and its download also with a
  cloud voice while `press` is chosen.

### Which microphone

Settings › Orchestrator › Microphone saves the device's id and its name (`microphoneId`, `microphoneLabel`, set and
cleared together); neither saved = the system default. Every opening (a press, the wake word, a reopen after a
disconnect) goes through `openChoice` in `voiceIn.ts`, inside the 8 s limit below, and picks in this order:

1. the device with the saved id (a name that is missing or differs is saved);
2. the **one** connected device with the saved name: used with no message, and its new id is saved. Two with that name
   are not guessed between;
3. the system default, else another connected device: the stand-in.

- An empty list, or one with hidden ids or names, says nothing about what is connected: the default is opened first, the
  devices are listed again, and it switches when the chosen one is there. A listed device that is gone when it opens
  (`OverconstrainedError`, `NotFoundError`) gets the stand-in once; any other failure is shown.
- The stand-in never changes the saved choice. The pill names both, above "Listening…": "USB microphone isn't connected.
  Listening with Headset instead." ("Your chosen microphone" with no name saved), for 10 s, once per disappearance
  (`micNotice`, `noticedFor`). Each press looks again, also while the wake word keeps the stand-in open, and switches
  when the chosen one is back.
- Picking another one in Settings while the microphone is open (the wake word) swaps the stream inside the session
  (`syncMicrophone`); the old one closes once the new one is open.
- With no microphone the pill says "No microphone was found." `startError` reads the error's `name` too and never
  returns an empty line: Chromium's `OverconstrainedError` has an empty message, which used to show nothing.
- Names stay in the settings on this computer: never logged, never in telemetry (only the setting's key is).

**Why a saved id stopped matching** (reported on 1.11.0, Windows: after each restart the chosen microphone was "not
connected"). Measured on 2026-12-23 with the built app (Electron 45, Windows 11, unpackaged) on throwaway user data,
comparing the audio inputs of `enumerateDevices` between runs, with two real microphones and with Chromium's fake ones:

| Compared | Result |
| --- | --- |
| Before and after `getUserMedia` in one run | The same ids, and names shown, before any microphone was opened. |
| The permission checks that listing causes | Two `media` checks, `mediaType` `audio` (allowed) and `video` (refused); none without a `mediaType`. Allowing them all changed nothing in the audio inputs. |
| Three runs on the same user data, closed normally | The same ids. |
| A run killed after 20 s, then another | The same ids: the salt was in `Preferences`. |
| A run on new user data killed within seconds, then another | **New ids**, each time: the salt was not written yet. |
| After `session.clearStorageData()`, then another run | **New ids**: the salt is replaced. |
| Another user data folder | Other ids. |

So the ids being hidden until the microphone opens (the permission check) is ruled out, and `permissions.ts` is
unchanged. The id does change when the profile's salt (`media.device_id_salt` in `Preferences`) is lost: Chromium hashes
the ids with it, and writes it some seconds after it is made. **The report itself, a new id after every restart, was not
reproduced:** with a salt on disk the ids stayed the same, and oIDE never clears the storage of its own session. Not
tested: the packaged app, the reporter's profile, and a device that Windows itself lists anew (another USB port, a
Bluetooth headset that connects later). The saved name covers a new id whatever its cause; the stand-in covers a device
that is really away.

### Focus in a preview or a panel

A design preview and an extension panel are sandboxed iframes: keys pressed there go to the iframe and never reach the
window's own listener, and the global shortcut is off because the window has focus. So main looks at each window's keys
first (`before-input-event`) and acts only when `webContents.focusedFrame` is a child frame; with the focus in the page
the window handles its keys itself, so one press never counts twice. It tells that window only: `voice.event`
`press`, `release` and `cancel` (Esc), which go through the same `push()` and `cancel()` as the keys, so hold and tap
are the same. The release is sent when the key or a modifier goes up, wherever the focus is by then, or when the window
loses focus. The iframe itself is never asked: its content is untrusted and must not be able to open the microphone.

**The key-down is not blocked, on purpose.** After a prevented key-down Chromium drops the key-ups that follow, before
`before-input-event` sees them (checked on Electron 45), so the release would never come and the microphone would stay
open. The iframe therefore still sees the shortcut go down (it sees every key typed in it anyway). The shortcut's key-up
is blocked, because Space going up clicks the iframe's focused button. No other key is blocked.

Combos are matched by one implementation, `packages/protocol/src/key-combo.ts`, which the renderer's `lib/keymap.ts`
re-exports.

### From another app

`PushToTalkShortcut` (main) registers the shortcut with the operating system while no oIDE window has focus. It looks
half a second after the first window has loaded (so a window that opened without focus has the shortcut too, and the page
already listens to main), on each window focus and settings change, and at each blur, then once more 300 ms later
(`FOCUS_RECHECK_MS`) in case the first look still saw a focused window.

- **Another app holds it.** It is tried again each time focus leaves oIDE, never on a timer, so it works once that app
  lets go of it. A refusal and the later success are logged once each.
- **It cannot be a global shortcut.** `toAccelerator` refuses a key with no modifier (every other app would lose that key)
  and keys not in its table. The shortcut still works inside oIDE.
- **The state** (`VoiceShortcutStatus { combo, state }`: `working`, `taken`, `unusable`) is in `voice.status` and goes to
  every window as `voice.event { shortcut }` when it changes. The last one is kept while an oIDE window has focus. There
  is none before the first try and, except for `unusable`, while the orchestrator is off. Settings › Orchestrator shows
  `taken` and `unusable` under Push to talk; it ignores a result for another `combo` than the saved one.
- **Saving a shortcut** (or turning the orchestrator on) in a focused window tests it at once: registered and released in
  the same step, so Settings says straight away that it is taken. Otherwise it stays unregistered while a window has focus.
- **One warning per shortcut and app run**: main sends `voice.event { shortcut-taken }` to the window used last, which
  writes the line with the shortcut's label. The toast stays until closed (the person is usually just leaving for the other
  app) and goes when the shortcut works or is changed.

Telemetry: `voice_shortcut { state }`, never the shortcut.

### What came of a press

Every press has one outcome (`VoicePressOutcome`), reported once by the window (`voice.pressed`). From the press until
main has opened the session the pill shows "Opening the microphone…"; then it shows Listening, or the line of the
reason. The lines are one table, `VOICE_PRESS_LINES` in `packages/protocol/src/voice-in.ts`, so the pill and the
notification say the same.

| Outcome | When | On screen |
| --- | --- | --- |
| `listening` | the session is open | "Listening…" |
| `ended` | the press ended the tapped session that was listening | nothing more |
| `cancelled` | Esc, a second tap or a session that took over, before it listened | nothing |
| `off` | the orchestrator is off (its button can still be held) | its line |
| `needs-model` | no speech model yet | the download offer (none beside "Set up voice" in the open panel); its line while the model's status is not known |
| `not-set-up` | no speech model, after Not now | its line |
| `mic-blocked`, `no-mic`, `mic-not-opened` | the system refuses it, there is none, or it did not open in time (or another program holds it) | its line |
| `mic-needs-https` | web mode, on a page that may not use a microphone (plain HTTP, not localhost) | its line |
| `released-early` | a held key was let go before it listened | its line |
| `no-window` | the global shortcut with no oIDE window open; main finds this one itself | the notification |
| `failed` | anything else, settings that are not loaded and a microphone unplugged before it listened included | the error itself, or its line |

- **As a value**: `useVoiceIn` has the reason in `failure` beside the line in `error`, for a page that shows more than the line (setup's
  refused microphone). It is null once a press starts, and for an error with no such reason. Never compare the texts.
- **On setup's Voice step** ([setup](setup.md#trying-it)) the page itself shows what is heard, what was sent and a refused microphone, so the pill leaves
  those out while it is open (`useVoiceOnPage` in `components/orchestrator/voiceOnPage.ts`).
- **Who lets go**: the shortcut's key-up ends only a press of the shortcut. Space held on setup's circle is that button's own hold.
- **Log**: main writes one info line per press to `main.log`, for example
  `[voice] push to talk: pressed by global shortcut, mic-blocked` (key, button or global shortcut). Never what was
  said, an error's text or the microphone's name: `voice.pressed` takes the enums only.
- **Desktop notification** ("oIDE is not listening" and the line): only for a reason in this table, after a press of the
  global shortcut, while no oIDE window has focus. It answers the person's own key press, so a pause of notifications
  does not hold it. A click brings the window forward.
- **After the key is let go**: the controller keeps the ids of its sessions, because main's `error` and `final` can
  come after the release. A failed transcription then shows its error, and a push or a tap with no speech in it shows
  "Nothing was heard." (an empty `final`; not for Esc or the wake word). Another window's are ignored.

### When the microphone is slow, hangs or goes away

The controller (`voiceIn.ts`) never waits for a microphone without an end, and says why it is not listening:

| What happens | What the pill says | The microphone |
| --- | --- | --- |
| It does not open within 8 s (`MIC_OPEN_MS`) | "The microphone did not open. Check that it is connected, or pick another in Settings › Orchestrator." | A stream that comes later is closed, never used. The next press asks again. |
| A held key is let go before it listens | "The microphone was still opening. Hold until you see Listening." | Closed as soon as it opens, unless another session (the wake word) uses it. |
| Esc, or a second tap, before it opened | nothing | The same. |
| A tap before it opened | nothing: it keeps waiting, then listens | Stays open for the tap. |
| It goes away (the track's `ended` event) | "The microphone was disconnected." | The session ends and what was heard is dropped, since it may be half a request. The next press opens a new stream. |

With the wake word on, a disconnect reopens the microphone on its own once, and not again within a minute
(`MIC_REOPEN_MS`), so a failing device is never retried in a loop. When that one try fails, the wake word stays off until
the next push ends or its settings change. The message of the session that ended stays in the pill until Dismiss or the
next press, also when the wake word's session comes back. The 8 s include the system's permission prompt: allowing it later than
that needs one more press.

**Partial transcripts**: while the person speaks, the utterance so far (of a long message, its current piece) is decoded about every 800 ms of new speech
(skipped while a decode runs) and shown in the pill. **`startOnPartial`** ("start working before I finish
talking"): at the first 300 ms of quiet, the utterance is decoded once more; when the text reads as a complete
request (`isClearlyComplete`: three or more words, ends a sentence, does not end on "and", "the", "um"…) it is sent
at once, before the pause (900 ms, or `tapPauseMs` after a tap), and that utterance is not sent again. When the person speaks again while that
check is decoded, its text is only the start of the request: it is shown as a partial and not sent, and the request
goes on with all its audio until the next short quiet, the pause or the key let go. Quiet during the decode does not
count as speech.

### Pause before sending

Settings › Orchestrator › Listening › **Pause before sending** (`tapPauseMs`, whole ms from 900 to 10,000, default 900) is
how long the person can be quiet after a tap before the request goes out. `listen()` reads it for `toggle` sessions: a
tap in oIDE and a press from another app alike.

- It counts the quiet since the last speech; speaking again starts the count over, and all of it is one message.
- The next press sends at once; Esc drops it.
- `startOnPartial` can send a complete sentence sooner; the row says so while that switch is on.
- A long request is still one message, up to 15 minutes ([long messages](#long-messages)). With "When I press again"
  ([hands-free dictation](#hands-free-dictation)) no pause sends, and the row is hidden.
- It is read as audio arrives, so a change needs no restart.
- Not changed by it: a held key (sends on release), a request after the wake word (900 ms, `PAUSE_MS`), a tap with no
  speech (8 s).
- A cloud voice does not use it, and the row is hidden: the provider decides when a turn ends. When a cloud voice is not
  available and a tap carries on with local voice, the saved value applies.

**Approvals**: while a session is open, `ConfirmationService.setVoiceSession(true)` lets approval countdowns show
with no window; every partial and every finished piece goes to `ConfirmationService.hear`, so "cancel" stops a countdown before the utterance
ends ([orchestrator](orchestrator.md#voice-approvals-mainservicesorchestrator-approvalsts)).

## The model

| `sttModel` | Download | Notes |
| --- | --- | --- |
| `whisper-tiny` | 104 MB | Fastest; weakest on names. |
| `whisper-base` (default) | 161 MB | About 0.3 to 0.4 s for a 4 s request on a laptop CPU (2 threads). |
| `whisper-small` | 375 MB | Most accurate; slower on older CPUs. |

Multilingual Whisper (OpenAI, MIT weights), int8 ONNX exports by the sherpa-onnx project
(`csukuangfj/sherpa-onnx-whisper-<size>` on Hugging Face). Voice setup (below) offers it
with the Kokoro voice when the orchestrator is turned on; the first press with no model offers it on its own (the pill
states the size), except while the open panel has the voice setup offer. `voice.downloadModel` / `voice.cancelDownload` / `voice.removeModel`, progress on
`voice.event { model }`. Downloads only: nothing is uploaded.

## The spoken language

Settings › Orchestrator › Spoken language (`sttLanguage`, default `en`; local voice only). The offered languages are
one list, `STT_LANGUAGES` in `packages/protocol/src/stt-languages.ts`: every language of multilingual Whisper tiny,
base and small except Russian (decided 2026-12-22), with Whisper's own codes (Javanese is `jw`). Removing a line there
stops offering it. English works best; quality differs between languages.

- **Never guessed**: there is no automatic choice. Whisper guessed again on each decode, and noisy English came out as
  fluent text in another language. The language goes with each `transcribe` request and is set on that utterance's
  stream, so another language needs no second model load.
- **One utterance, one language**: it is read when the utterance's speech starts and used for its partials and its
  final text; a change applies to the next utterance.
- **The wake word is always checked in English.** For "Hey oIDE, …" in one breath with another language, that audio is
  decoded again in the spoken language, and those words are sent (also to a cloud voice, `realtime.ask`); the English
  text is never shown or sent. When the second text has no recognizable wake word it is sent as heard, unless
  only the wake word had been found so far and an English check of the whole audio finds nothing after it: then it was a
  bare "Hey oIDE", and the request is still to come. In English the
  check's own text is used, with no second decode.
- **Still English**: spoken replies ([voice out](voice-out.md)), "Hey oIDE" and the cancel words. Those are matched on
  the transcript, so a language written in another script may not show a spoken "cancel" as that word; Cancel and Esc
  always work. `isClearlyComplete` (`startOnPartial`) also knows only English open endings and `.`, `?`, `!`.
- The helper decodes a request with no offered code in English (`sttLanguageOrEnglish`), because the engine answers an
  unknown code with empty text and no error.
- **How much text**: the engine writes at most 6 tokens per second of audio and stops there, wherever the text is.
  A language can have a higher limit, `maxTokensPerSecond` in `STT_LANGUAGES`, sent with each `transcribe` request and
  set on that utterance's stream. No language has one today.

### Checking a language

`apps/desktop/src/main/voice/languages.eval.test.ts` shows, from recordings of people, whether the default limit cuts
a language's transcripts short. It never downloads anything, and **recordings are never committed**: keep them in a
folder outside the repository.

1. In that folder, make one folder per language, named with its code in `STT_LANGUAGES`. Put in `<name>.wav` (16-bit PCM,
   16 kHz, mono) and, beside it, `<name>.txt` with the spoken words. Say requests as you would to the orchestrator, at
   a normal and at a fast pace. Leave under half a second of quiet at each end: the limit counts every second of audio,
   so a long quiet hides a cut.
2. Point `OIDE_STT_MODEL_DIR` at a downloaded model (`<userData>/voice/stt/whisper-base`) and `OIDE_STT_RECORDINGS_DIR`
   at the folder, then run
   `pnpm vitest run apps/desktop/src/main/voice/languages.eval.test.ts --reporter=default` (the reporter Vitest picks
   when an agent runs it hides the printout). Without both variables only its unit tests run.
3. Each recording is decoded at the default limit and at 20, and gets one line with the expected text, both results and
   whether the default was cut short (the second text goes on exactly where the first stops). One line per language
   counts them.
4. Add a row below. Set `maxTokensPerSecond` only for a language whose recordings were cut short, and only when the
   longer text is what was said: a transcript that repeats itself also gets longer. The
   engine prints a warning when it stops at a limit, also at 20.

**Tested so far: only English was tried**, with oIDE's two fixtures (synthetic speech). No recordings of people were
supplied yet, so no other language is judged and no limit is set.

| Language | Date | Model | Recordings | Result | Limit |
| --- | --- | --- | --- | --- | --- |
| English (`en`) | 2026-12-22 | `whisper-small` | 2, synthetic (the test fixtures) | 0 cut short, 0 different text | none (default) |

## Web mode

On a server ([web mode](web-mode.md#the-microphone), ADR 0060 amendment 2026-12-27) push to talk, tap to talk, the wake word and
voice setup work as here, with these differences:

- **Order.** `lib/web/voiceQueue.ts` (`VoiceQueue`, used by `lib/web/bridge.ts`) sends a session's `voice.audio`, `voice.tap`,
  `voice.hold` and `voice.close` one after another, each once the one before it is answered, and joins the audio that waits up
  to `VOICE_AUDIO_CHUNK_MAX`. A cancel goes out at once and drops what waits.
- **A bad connection ends the session**, and nothing of it is sent: a request that fails, an answer that takes over 10 s
  (`VOICE_ANSWER_MS`; not `voice.close`, which answers once the words are sent), more than 10 s of waiting audio
  (`VOICE_WAIT_MAX_MS`), a dropped event stream (`VoiceInController.disconnected`), or over 10 s of speech before the server
  opened the session (`OPENING_MAX_MS`). The calls fail with `[connection_lost] <line>`, the pill shows the line, and only the
  cancel goes out (tried five times). When the words were already on their way the line says that they may not have arrived. The
  wake word starts again quietly, once a minute at most.
- **A session belongs to its tab** (`VoiceTab`, `ctx.activeTab`): when the tab closes or its stream drops, `VoiceInService`
  ends it and drops what is not sent yet, also what is being transcribed or kept for the speech model. `voice.open` from a page
  with no open stream is `unavailable`. The page itself cancels on `pagehide`: a closing tab gets its `blur` after that, which
  would count as letting go of the key. The tab's id goes along with the words, so a drive moves the tab the person spoke in.
- **The wake word listens in one tab**, the one used last. Each tab with the setting on asks (`voice.open { wake }`) when it
  connects and gets the focus; the server refuses it with `conflict` while the tab used last listens, or while someone talks in
  another tab, and the refused tab closes its microphone and says nothing. Before `voice.open` the bridge waits until its event
  stream is up and the server has heard of its focus; a tab that gets the focus while it is being refused asks once more
  (`wakeAgain`), and so does one that is replaced within 2 s of getting the focus (`WAKE_FOCUS_MS`): the other tab's request had
  reached the server first.
- **One microphone per server**: a press takes over from any other tab, which says "Another oIDE tab started listening, so what
  you said here was not sent."
- **Answers and events cross.** They come on different connections, so an answer never replaces a model or setup status from an
  event that came while it was under way (`ask` in `voiceSetup.ts`, `askModel`): Cancel's answer would bring the progress back.
- **HTTPS.** A page on plain HTTP that is not localhost has no `navigator.mediaDevices` (`microphoneNeedsHttps`). A press then
  says so (`mic-needs-https`), and so do Settings and voice setup's last line. The line says to open oIDE at an https:// address. A refused permission points to the browser's site settings
  (`VOICE_PRESS_LINES_WEB`).
- **A phone** has [the microphone button](#the-microphone-button) instead of the shortcut.
- **The shortcut** and its label follow the browser's OS (`keymap.mac`). There is no "from another app", and keys pressed inside a
  preview or an extension panel are not heard.
- **A cloud voice** is heard only in the tab that talked, and its connection closes with that tab
  ([realtime voice](realtime-voice.md#in-web-mode)).

## Setting up voice

Turning the orchestrator on is the only setup step (`main/voice/voice-setup.ts`, `VoiceSetupService`). In
[first-run setup](setup.md#voice) one button does both: it turns the orchestrator on and starts this download, so the offer below never
shows. Cancel there also turns the orchestrator off again when that button had turned it on.

- **Only while [its switch](orchestrator.md#the-switch) is on.** Off, push-to-talk does nothing, so there is no offer, no
  Retry and no "Voice is ready" (also not aloud); only a download under way still shows, with Cancel.
- **One offer.** Once the orchestrator is on (Settings › Orchestrator's switch, or the first typed message, which turns it on) with
  the local voice mode and either model missing, the panel and the line under the switch in Settings show "Set up
  voice: speech recognition and speech, about 315 MB, downloaded once. Typing works now." with Set up and Not now
  (`VoiceSetupLine`). The size is what is missing, from `STT_MODELS[sttModel]` plus `KOKORO_MODEL`
  (`voiceSetupBytes`), never a fixed number. Nothing downloads before Set up. Cloud voice modes never
  offer it. In web mode the models download to the server, and the offer says so.
- **Set up** downloads the speech model of `sttModel`, then the Kokoro voice ([voice out](voice-out.md)), one after the
  other in main, through their own stores (`SttModelStore`, `TtsModelStore`: same pinned revisions, SHA-256 and size
  checks; a model already there is skipped). One progress line with the combined bytes and Cancel; the bottom pills do
  not repeat it. Cancel stops the download under way and its `.part` files are removed; the offer comes back. The
  stores do not resume a `.part` file: a download that stopped starts that file again (files already done are kept).
- **When it ends**, both engines load (`VoiceInService.prewarm`, `VoiceOutService.prewarm`) and the voice makes
  a very short piece of audio that is not played (`VoiceOutService.check`, the picked voice and speed; skipped with no
  voice picked): loading can succeed on a computer where making audio fails. Then the line says "Voice is ready. Hold
  Ctrl Space to talk." (on a touch device "Tap the microphone to talk.") and, when Speak replies is on, it is said aloud (`VOICE_READY_LINE`, unless a held reply is
  already being spoken). When the check fails, the line says "Voice is downloaded, but it could not speak on this
  computer. Typing to the orchestrator still works." (`VOICE_CHECK_FAILED_MESSAGE`; the engine's reason goes to the log
  only) with Retry, which downloads nothing and loads and checks again.
- **Not now**, or "I'd rather type" in first-run setup: no offer again this session (main remembers it until quit). The first-use offers stay as the fallback
  and ask once more: the push-to-talk pill (the speech model) and the voice pill (a line that could not be spoken later).
  Neither pill offers anything while this offer is in the open panel (`usePanelOffersVoice`): an offer that is up, or that a press
  or a line would bring up, is dropped, and the next press or line without the panel's offer brings it.
  Not now on those too, and nothing asks again this session: a later press says "Voice is not set up. Set it up in
  Settings › Orchestrator; typing works now."
- **Offline or failed**: one readable line ("Voice could not be set up: the speech recognition model did not download
  (no connection). Typing to the orchestrator still works.") with Retry. Typing never waits for any of it.
- **No lost first request.** A push or tap while the speech model downloads opens a session as usual (`voice.open`
  finds the download under way through `SttModelStore.downloading`); no partials are made, and when the utterance
  ends (the key let go, or the pause) the microphone closes, `voice.event { waiting }` says it is kept ("Heard you. It
  goes to the orchestrator as soon as the speech model is ready"), and it is transcribed and sent once the model is in,
  with no second press. A failed download reports it and sends nothing. A reply that could not be spoken while Kokoro
  downloaded is spoken then (its first two sentences), unless a newer turn started ([voice out](voice-out.md)).
- **Settings shows the state.** Under Listening, "Speech model on this computer"; under Speaking, "Voice model on this
  computer": Downloaded with Remove (frees the space; refused while it downloads), or Not downloaded · Download (size),
  or the download's progress with Cancel. Choosing a speech model size that is not downloaded shows its Download right
  there, not on the next press.
- **Telemetry**: `voice_model_download` and `voice_out_model_download` carry `source` (`setup`, `settings`, `prompt`).
  Never text or audio.

| Command / event | Input → output |
| --- | --- |
| `voiceSetup.status` | none → `VoiceSetupStatus { available, offer, stt, tts, bytes, download?: { received, total, part }, error?, ready }` |
| `voiceSetup.start` | none → status: Set up or Retry (runs in the background) |
| `voiceSetup.cancel` | none → status |
| `voiceSetup.dismiss` | `{ what: offer \| ready \| error }` → status (offer: Not now for the session) |
| `voiceSetup.event` (push, every window) | `{ kind: 'status', status }` |

## Security and privacy

- **Permission**: Electron's media permission is granted to oIDE's own top-level page only, for audio only
  (`main/security/permissions.ts`); the camera, a screen, an artifact preview or an extension panel is refused.
- **CSP**: unchanged on purpose. `getUserMedia` is not a CSP fetch, and the `ScriptProcessorNode` loads no worklet
  script, so neither `blob:` nor another script source had to be allowed.
- **Audio** stays in main's memory until it is transcribed, at most about 28 s of it at a time, and is dropped then (longer only
  while the speech model still downloads); it is never written, logged or sent.
  The engine process gets samples and returns text. Telemetry has no text and no audio.
- **Web mode**: the audio crosses the network to the person's own oIDE server, over HTTPS unless the page is on localhost, and
  is kept there in memory only, as above. No text there says that it stays on this computer.

## IPC (`packages/protocol/src/ipc.ts`, `voice-in.ts`)

| Command | Input → output |
| --- | --- |
| `voice.status` | none → `VoiceStatus { available, model: VoiceModelStatus, shortcut?: VoiceShortcutStatus }` |
| `voice.downloadModel` | `{ source?: settings \| prompt }` (telemetry) → `VoiceStatus` |
| `voice.cancelDownload` / `voice.removeModel` | none → `VoiceStatus` |
| `voice.open` | `{ trigger: push \| toggle \| wake }` → `{ sessionId }`; `needs_model` before the download (a push or tap during it opens and is kept: Setting up voice) (not for a push or tap with a cloud voice, which streams to the provider: [realtime voice](realtime-voice.md)); in web mode `unavailable` without a connected tab and `conflict` for a wake word that listens in another tab |
| `voice.audio` | `{ sessionId, pcm }` (base64 16-bit 16 kHz mono, at most 1 s) → ok |
| `voice.tap` | `{ sessionId }` → ok (a held session becomes a toggle); `needs_model`: a [hands-free dictation](#hands-free-dictation) with a cloud voice and no speech model |
| `voice.hold` | `{ sessionId }` → ok: the key is held, not tapped (sent only with a cloud voice and `tapSend: 'press'`) |
| `voice.close` | `{ sessionId, cancel }` → ok |
| `voice.pressed` | `{ source: key \| button \| global, outcome }` → ok: the window reports one press ([What came of a press](#what-came-of-a-press)); the orchestrator is refused it |

Event `voice.event`: `state` (idle, spotting, listening, transcribing), `partial`, `final { sessionId?, text, sent }` (no id: a cloud voice's turn),
`speech { speaking }`, `spoken { sessionId, seconds }`, `notice { sessionId, notice: gap | quiet | length }`, `model { status }`, `waiting { sessionId }` (kept for the speech model), `closed { sessionId, reason: ended | replaced }`, `toggle`,
`press` / `release` / `cancel` (keys pressed in an iframe, to that window only), `shortcut { status? }`,
`shortcut-taken { combo }` (one window: [from another app](#from-another-app)),
`error { sessionId, message }`.

## Tests

- `main/voice/voice-in.test.ts` replays WAV fixtures (`main/voice/fixtures/`, speech made with the Windows speech
  synthesizer, padded with 0.5 s of quiet before and 1.5 s after) 100 ms at a time: transcribed and sent once (push),
  toggle ends at the pause, `tapPauseMs` (a pause inside it, a press and Esc during it, the default, what it leaves alone), cancel, `startOnPartial` early and not (also with speech, or only quiet, during its decode), the wake word with and without it, the language each decode asks for (English, another one, a change between two
  utterances, "Hey oIDE, …" in one breath), a bare "Hey oIDE" matched before its pause (then a request, nothing for 8 s,
  noise, a cloud voice, another language), refusals.
  With `OIDE_STT_MODEL_DIR` pointing at a folder with `<size>-encoder.int8.onnx`, `<size>-decoder.int8.onnx` and
  `<size>-tokens.txt`, it also runs the real engine on the fixture and checks that it
  reports each offered language's code back, and a message of 70 s (skipped otherwise: tests never download).
  "a long message": 10 minutes held, where every sample from the first sound on is followed through the pieces (with and
  without pauses around the cuts), one message, one `listening` state and the audio released (weak references after a
  garbage collection); the time spoken; "When I press again" (30 s pauses, 2 minutes of quiet, the global toggle); 15
  minutes; Esc; a piece that fails once, twice, or all of them; a cancel word; a cloud voice that gets no audio of a tap.
- **Web mode.** `lib/web/bridge.test.ts` (delayed answers: the order, the joined audio, the close last, a cancel that does not
  wait; a dropped, refused, slow or silent connection sends only the cancel), `voiceIn.test.ts` ("web mode"), `microphone.test.ts`
  (the sample rate fallback, both rates failing, no HTTPS, a refused permission), `voice-in.test.ts` ("a browser tab owns its
  session"), `server/voice-tabs.test.ts` (the real web server with two tabs: a closed one, the wake word in one), and in a real
  browser `apps/desktop/e2e/web-voice.spec.ts` ([web mode](web-mode.md#end-to-end-tests)).
- `services/orchestrator.test.ts`: a text over `ORCHESTRATOR_SEND_MAX` arrives whole as the first message, as a later one and
  after a turn.
- `renderer/src/lib/voice/voiceIn.test.ts`: push-to-talk start and stop, tap, Esc, the global toggle, and the wake
  word off never opening the microphone between pushes (on: one stream for both), and its start at launch whichever of
  settings and `voice.status` comes first; a press while the last
  request is transcribed; a microphone that never opens, opens
  late, or is let go of, cancelled or tapped before it opens; a disconnect, and its single reopen for the wake word.
  "the microphone button" (tap, Send, Cancel while it opens) and "a touch device leaves the page" are there too; the button itself is in
  `OrchestratorButton.test.tsx` and `OrchestratorPanel.test.tsx`, and at phone size in `e2e/web-voice.spec.ts`.
  `microphone.test.ts`: the ended track, the suspended context and the one made in the press, on fake browser audio. `voiceIn.keyboard.test.ts` (jsdom)
  drives the same keys with real `KeyboardEvent`s: their key and modifier fields are prototype getters, so the
  controller copies them one by one; spreading the event drops them (the shortcut threw on every key).
- `main/voice/push-to-talk-shortcut.test.ts`: registered only without focus, the first look, the second look after a blur, a
  refused shortcut tried again when focus leaves, the state, one warning per shortcut, the test on saving, the log lines.
  `shortcutStatus.test.ts`: the last result and the toast; `OrchestratorSection.test.tsx`: the lines in Settings.
- `main/voice/push-to-talk-frame.test.ts`: what each key does with the focus in an iframe and in the page. In the built
  app, `apps/desktop/e2e/push-to-talk-frame.spec.ts` holds, taps, cancels and loses the window's focus in a design preview
  and in an extension panel (keys through `sendInputEvent`: Playwright's own keyboard skips `before-input-event`).
- What came of a press: `main/voice/push-to-talk-outcome.test.ts` (the log line, when it notifies),
  `test/integration/push-to-talk.test.ts` (the same through the real services, with notifications paused),
  `voiceIn.test.ts` (each outcome once, and events after the release) and `VoicePill.test.tsx` (what shows).
- `languages.eval.test.ts`: what counts as cut short (always run), and the check of real recordings
  ([Checking a language](#checking-a-language); skipped without its two variables).
- `stt-engine.test.ts`: the language goes with each request and another one does not load the model again; a language's token limit goes with it, and none is sent for a language without one; a helper crash fails what was pending and the next request starts a new helper and reloads
  the model; the idle stop; nothing after dispose. `nodeSttHelper`: the real `stt-worker.ts` in a real Node process with a
  fake engine (`fixtures/fake-sherpa.mjs`, no model): samples arrive byte for byte, a killed helper fails only its request,
  none is left after dispose or after its server was killed. `sherpa.test.ts`: the message when the engine cannot load.
- The always-run fixture test checks the engine gets the fixture's speech sample for sample (the transcriber is
  scripted there); the real Whisper run on the fixture needs `OIDE_STT_MODEL_DIR`, since tests never download a model.
- `chooseMicrophone.test.ts`: the order of the choice, shared names, hidden ids, the stand-in's name, one fallback, nothing
  left open. `voiceIn.test.ts` ("which microphone"): the saved id and name, the message once per disappearance, back again,
  the swap with the wake word on, no microphone, errors with no message. `VoicePill.test.tsx`: the line with "Listening…".
- `apps/desktop/e2e/microphone-restart.spec.ts` picks one of Chromium's fake devices (`--use-fake-device-for-media-stream`),
  restarts on the same user data (`launchApp`'s `userData` and `args`), sees it still chosen and opened, then a missing one.
- `apps/desktop/e2e/orchestrator-design.spec.ts` plays `create-a-design.wav` through the window's microphone path in
  the built app (the orchestrator button held) with `OIDE_E2E_STT` (unpackaged builds only, `Platform.scriptedStt`):
  a scripted transcriber (`scriptedTranscriber`, text for speech, '' for quiet) stands in for Whisper and the model
  counts as installed (`SttModelStore` `assumeInstalled`); `scripted-stt.test.ts` covers both
  ([orchestrator](orchestrator.md#end-to-end-create-a-design-for-this-brief)).
- `voice-setup.test.ts` (the real stores, a fake Hugging Face): no download before Set up; both in order with combined
  progress, then prewarm, the check and "Voice is ready"; a failed check gives its own error and
  Retry downloads nothing; one model already there downloads only the other; Cancel removes the partial files; offline gives one line and Retry works; Not now; cloud modes, and a main without voice, never offer.
  `voice-in.test.ts`: a push during the download is sent once the model is ready with no second press; a tap during it
  ends at the pause, and a failed download sends nothing. `VoiceSetupLine.test.tsx` (the panel) and
  `OrchestratorSection.test.tsx` (Settings): the offer and its sizes, Not now, progress and Cancel, Retry, ready, the
  Downloaded / Remove rows and a model-size change offering its download. `voiceIn.test.ts`: a press during the download
  opens a session; after Not now twice nothing is offered.
  `VoiceSetupLine.test.tsx` also: a tap on the microphone brings no second offer beside "Set up voice", and does without it.
- `stt-models.test.ts` (checksums, cancel, remove, the download source), `push-to-talk-shortcut.test.ts`, `permissions.test.ts`,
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
4. With no model and the orchestrator's panel closed, the first press shows "Voice needs the on-device speech model Whisper base (161 MB, downloaded
   once…)". Download: the progress line counts up to 100%, then the next press records. Cancel mid-way: no
   `.part` file is left in `<userData>/voice/stt/whisper-base/`.
5. Switch `sttModel` to tiny or small: the next press offers that model's download with its own size.
6. Offline: the download fails with a readable line; back online, Download works.

**Voice setup (fresh user data)**
- 7a. Start with fresh user data (`--user-data-dir` to an empty folder, or delete `<userData>/voice`). Turn the
   orchestrator on in Settings › Orchestrator: under the switch, and in its panel, "Set up voice: speech recognition and
   speech, about 315 MB, downloaded once. Typing works now." Nothing downloads yet.
- 7b. Set up: one progress line counts the combined MB (speech recognition, then speech); the bottom pills show no
   second progress line. Type a request in the panel during the download: the orchestrator answers as usual.
- 7c. Hold Ctrl+Space during the speech recognition part, say "Create a design for this brief", let go: the pill says it
   is kept; when that model is in, the request reaches the panel with no second press.
- 7d. When both are in: "Voice is ready. Hold Ctrl Space to talk." in the panel, and said aloud (Speak replies on). Talk
   once: the request is heard and the reply is spoken.
- 7e. Cancel mid-way: no `.part` file is left under `<userData>/voice/`; the offer is back. Not now: no offer again until
   quit; the first press offers the speech model once more; Not now there too and a press says where to set voice up.
- 7f. Offline, Set up: one line with Retry; back online, Retry finishes it. Settings › Orchestrator: both models say
   Downloaded; Remove frees the space and shows Download (size); switching to Whisper small shows its Download at once.

**Latency and behaviour**
7. Hold Ctrl+Space, say "Create a design for this brief", let go: the partial text shows while speaking; the request
   reaches the orchestrator's panel within about a second of letting go (whisper-base). Note the time per model.
8. Tap Ctrl+Space, speak, stop: it sends after the pause and the microphone closes. Tap, then tap again: it sends.
   With Pause before sending at 5 seconds, stop for 4 seconds in the middle: it is one message, sent 5 seconds after the last word.
9. Esc while holding: nothing is sent.
- 9a. **Ten minutes.** Settings › Orchestrator › "When I tap to talk, send" › "When I press again". Tap Ctrl+Space and read a
   text aloud for 10 minutes (an article of about 1,500 words), with a few pauses to think, one of them 30 s. Start one
   sentence by counting "one, two, three… sixty" without a breath, so a cut has no pause to use. While you read: the pill says
   Listening all the time, shows your last words, the time from 0:30 on, and "Ctrl Space sends · Esc cancels"; nothing
   reaches the panel. Press again: one message. Compare it with the text: the order is right, no sentence is missing, and the
   count is complete (one number at a cut may be garbled). Watch oIDE's memory in the task manager: it does not grow with
   the minutes.
   Done once without a microphone (2026-12-23, `whisper-small`): 1,577 words of the Windows speech synthesizer, 10 min 39 s with a
   30 s pause in the middle, streamed to `VoiceInService` as a tap with "When I press again". One message; no piece over
   27.5 s; 1,542 words the same, the others spelled differently ("sub agents"), no sentence missing. The
   transcription took about 6 s for each full piece. Not done yet: a person at a real microphone.
- 9b. The same text with the key held; letting go sends it. Then once more, with Esc after a few minutes: nothing is sent.
- 9c. Tap, say one sentence and leave: after 2 minutes the microphone closes, the sentence is sent and the pill says why.
- 9d. With a cloud voice and "When I press again": tap and dictate with pauses. The provider answers nothing in between, and the
   words arrive as one message. Hold: the conversation works as before.
10. `startOnPartial` on: a full sentence is sent before the pause ends; "Create a design for the…" then a pause waits.
11. With another app focused, press Ctrl+Space (a tap) and speak: it sends; oIDE's window does not need focus.
    Then block the microphone for oIDE in the system settings and press again: one desktop notification says why, also
    with notifications paused, and `main.log` has one `[voice]` line for each press.
    - Let another app hold the shortcut (for example PowerToys), then leave oIDE: one toast says so, and so does Settings ›
      Orchestrator. Free it there, go to oIDE and leave again: it works and the line is gone.
12. Wake word on: "Hey oIDE, open the board" sends "open the board"; ordinary talk without it sends nothing and shows
    nothing. "Hey oIDE", a pause of a few seconds, then "open the board" sends it too. Note the CPU use while people talk nearby.
13. Hold the orchestrator button in the top bar: same as holding the shortcut; its circle grows with the level.
14. Click inside a design's preview, then in an extension panel (Browser preview): hold, tap and Esc work as in 7 to 9,
    and holding while switching to another app ends the hold.
15. Pick a microphone that is not the system default, quit and start again: Settings shows it by name, and a press uses it
    (the system's microphone settings show which one is in use). Do it three times.
    - Unplug it and press: the pill says "… isn't connected. Listening with … instead." above "Listening…", and what is
      said is sent. A second press does not say it again. Settings shows its name with "(not connected)".
    - Plug it in again, also in another USB port, and press: it is used, with no message.
    - Wake word on: pick another microphone in Settings; the system shows the new one in use, and "Hey oIDE" works on it.
    - With every microphone unplugged or disabled, a press says "No microphone was found."
16. Unplug the microphone (or turn a Bluetooth headset off) while holding the shortcut: the pill says "The microphone was
    disconnected."; the next press listens on the microphone that is left.
17. The same with the wake word on and nothing held: the message shows, and after Dismiss the pill says "Listening for
    “Hey oIDE”" again (on a connected microphone). Plug it in again, then press: it listens.
18. A slow microphone (a Bluetooth headset that has to switch profile): hold the shortcut for about half a second and
    let go before "Listening…" shows. The pill says the microphone was still opening, and the system's microphone mark
    goes away. A quick tap instead starts listening once it is open.

### On a phone

Open oIDE at its https:// address, with the orchestrator on and the speech model downloaded. For the first two steps the
site's microphone permission must be unanswered (iPhone: Settings › Apps › Safari › Microphone, or the page menu › Website
Settings; Android: Chrome's page info › Permissions › Reset).

**iPhone (Safari)**

1. Tap the microphone in the top bar. Safari asks; the line says "Opening the microphone…" with Cancel.
2. Allow it and speak **without touching the screen again**: the level moves and the words show. If the level stays still until
   a second tap, the context did not start (`prepareAudio`): write that down here.
3. Pause: the request goes out once, and Safari's microphone sign goes off.
4. Tap, speak, then Send. Tap, speak, then the Stop button. Each request arrives once.
5. Tap, speak, then Cancel: nothing arrives.
6. Tap, speak, then go to the Home Screen; do it again and lock the phone. The microphone sign goes off, nothing arrives, and on
   return the line says that it stopped listening.
7. Turn the ringer switch to silent and do step 3 again. Take a phone call while it listens: it ends, and the next tap works.
8. Refuse the permission: the line points to the browser's site settings.
9. With VoiceOver on: the button is read as "Talk to the orchestrator", then "Stop and send", and "Listening…" is read.

**Android (Chrome)**

1. Steps 1 to 6, 8 and 9 above (TalkBack for VoiceOver).
2. With a Bluetooth headset connected, tap and speak.
3. Open `http://<server>:8080`: a tap says that it needs an https:// address.
