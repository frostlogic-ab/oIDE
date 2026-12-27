# ADR 0061: Voice out: oIDE speaks with Kokoro through sherpa-onnx

- Status: accepted
- Date: 2026-12-21
- Departs from: ADR 0052 (the Kokoro voice is installed and run by the video agent, never by oIDE; `test/video-voices.test.ts`
  checked that no code path in oIDE loads a TTS model) and the build brief (oIDE runs no inference itself). Builds on
  ADR 0059 (the orchestrator; Decision 9, speech out is Kokoro), ADR 0060 (sherpa-onnx in a utility process for voice
  in), ADR 0045 (heavy work in a utility process), ADR 0011 (telemetry) and ADR 0025 (web mode).

## Context
The person listens to the orchestrator instead of reading it: short progress lines while it works, and the start of
its reply when a turn ends. ADR 0059 picked Kokoro, the voice of video export, so it is local and free. Video export
never runs Kokoro in oIDE: its agent installs `kokoro-js` (transformers.js and ONNX Runtime, about 100 MB of native
code per platform) in its own scratch folder. The orchestrator cannot do that: a line must be spoken within a second,
by oIDE itself, without npm or an agent turn.

oIDE already ships sherpa-onnx (`sherpa-onnx-node`, Apache-2.0) for voice in, and sherpa-onnx runs Kokoro v1.0 from an
int8 ONNX export (`csukuangfj/kokoro-int8-multi-lang-v1_0`, Apache-2.0, the same 54 voices with the catalogue's ten
among them). In sherpa-onnx 2.x it reads English through Kokoro's own lexicons (misaki's dictionaries) instead of
espeak-ng, and skips a word they lack. Those lists hold base forms but not every inflection ("create" but not
"created", "agent" but not "agents"), checked on 2026-12-21.

## Decision
1. **Engine.** Kokoro-82M v1.0 runs through `sherpa-onnx-node`'s `OfflineTts`, in its own long-lived utility process
   (`out/main/tts-worker.js`, `main/voice/tts-engine.ts`): the model loads once, on the first line (or when the
   orchestrator starts, if downloaded), and stays loaded until ten idle minutes. A native crash never touches main.
   No new dependency: kokoro-js, transformers.js and ONNX Runtime packages stay out of oIDE (the guard test stays).
2. **The model downloads on first use, never bundled.** About 155 MB from a pinned Hugging Face revision
   (`KOKORO_MODEL` in `packages/protocol/src/voice-out.ts`): the int8 model, the voice table and Kokoro's US and GB
   lexicons, each checked against its SHA-256 and size before it takes its name in `<userData>/voice/tts/kokoro-v1/`.
   The first line that cannot be spoken offers the download (its size stated).
3. **Inflections.** At load, oIDE derives the plural, possessive, past and -ing forms the lexicon lacks from its base
   words with misaki's own suffix rules and writes them once next to the model as a further lexicon
   (`oide-inflections-v1-<accent>-en.txt`, about 20 MB). Replies are made speakable first: no Markdown, code, URLs or
   paths; numbers, versions and percentages as words; "oIDE" and acronyms spelled.
4. **Voice and speed** are Settings › Orchestrator's `voice` (the video export catalogue, `KOKORO_SPEAKER_IDS` from the
   model's own `speaker2id`) and its speed; a British voice reads with the GB lexicon.
5. **Playback in the window.** Main sends each sentence's audio (16-bit PCM, 24 kHz) to the window the person used last
   as soon as it is made; the window plays the sentences back to back with Web Audio. Nothing is written or sent.
6. **Stopping.** Voice activity in a voice session (barge-in), a spoken "stop" or "cancel", Esc twice within a second
   or Stop stops speech at once and drops every waiting line; the last three also interrupt the orchestrator's turn.
7. **Desktop only (web mode too since 2026-12-27, see the amendment); telemetry** `voice_out_line`, `voice_out_stopped`, `voice_out_model_download` (sources, outcomes,
   buckets; never text or audio).

## Consequences
- The orchestrator speaks on the person's own computer, after one 155 MB download, with the voice they picked for
  their videos; a short line starts playing about a second after it is asked for.
- oIDE now runs a second model itself, in a second helper process (about 300 MB of memory while loaded).
- Words neither in Kokoro's lexicon nor derivable from it (new names, rare words) are skipped by sherpa-onnx. The
  derived lexicon covers the common inflections; a grapheme-to-phoneme fallback can replace it later.
- With the wake word on, the microphone can hear the orchestrator's own voice; the window asks for the browser's echo
  cancellation, and barge-in in a wake session waits for "Hey oIDE".

## Amendment 2026-12-27: web mode speaks too
Decision 7 said desktop only. The web server (ADR 0025) runs the same voice helper as a Node child process, and the audio
is an ordinary event, so voice out now works in web mode. Voice in and voice setup followed the same day (ADR 0060, amendment 2026-12-27): each part has its own
availability (`voiceAvailability`, `Services.voiceAvailable`).

- **Where it runs.** The model is stored and runs on the server. Each sentence's audio is sent to the person's browser over
  oIDE's own event stream; it goes nowhere else and is not stored. Settings and the download offer say so.
- **One tab per line.** A line plays in the tab used last when its first sentence is ready, to its end. A line for another
  tab waits until the first has played, so two tabs never speak at once. `stop` goes to every tab. When the playing tab
  closes or its stream drops, its line ends on the server and the tab falls silent; a tab that never answers holds the next
  line at most 5 seconds past the end of its audio. With no tab open nothing is made.
- **Autoplay.** Browsers block sound until the person clicks or presses a key in the page. The first input turns the output
  on. A line that comes before is dropped, not kept: a late reply out of context is worse than one to read in the panel. The
  page says that sound is blocked and how to turn it on, and the next line plays.
- **Cloud voice.** Its connection belongs to voice in, so a cloud voice mode in the settings counts as local voice here.
- **No telemetry**, as for the rest of web mode.
