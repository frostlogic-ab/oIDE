# Video voices (the voice-over of an exported video)

An exported video has a voice-over spoken by a natural-sounding, open-source voice that runs on the user's own
computer: no cloud text-to-speech, no API key, no account. The user hears each voice in the export dialog and picks
one. Related: [protocol](protocol.md), [packaging](packaging.md) (third-party notices), [security](security.md).

## The model: Kokoro-82M

- **Kokoro-82M** v1.0 by hexgrad ([model card](https://huggingface.co/hexgrad/Kokoro-82M)), **Apache-2.0** weights
  (checked 2026-12-12, as was its ONNX export `onnx-community/Kokoro-82M-v1.0-ONNX`). 82 million parameters, runs
  on the CPU through ONNX Runtime, no GPU.
- Run from Node.js by **`kokoro-js`** (npm, Apache-2.0; 1.2.1 on 2026-12-12), which wraps transformers.js. The 54
  voice files ship inside the npm package; only the model weights download, about 90 MB (`q8`) from Hugging Face.
- Excluded: models whose weights are non-commercial (Coqui XTTS, F5-TTS and the like), and the OS's built-in voices.
  A newer model with Apache or MIT weights that is clearly better and runs on the CPU from Node may replace Kokoro;
  record that in the video export ADR.

## The catalogue (`packages/protocol/src/video-voices.ts`)

| id | Label | Accent | Gender |
| --- | --- | --- | --- |
| `af_heart` (default) | Heart | American | female |
| `af_bella` | Bella | American | female |
| `af_nicole` | Nicole | American | female |
| `am_michael` | Michael | American | male |
| `am_fenrir` | Fenrir | American | male |
| `am_puck` | Puck | American | male |
| `bf_emma` | Emma | British | female |
| `bf_isabella` | Isabella | British | female |
| `bm_george` | George | British | male |
| `bm_fable` | Fable | British | male |

Picked from Kokoro's English voices by its own quality grades (the best-graded of each accent and gender; Kokoro's
D-graded voices are left out). The module also exports `VideoVoiceId` (a Zod enum of the ids),
`DEFAULT_VIDEO_VOICE`, `VIDEO_VOICE_SPEEDS` (`0.9`, `1`, `1.1`; `VideoVoiceSpeed` validates one) and
`VIDEO_VOICE_SAMPLE_TEXT` ("Here's a quick look at what your app can do.").

## The helper: `speak.mjs`

`apps/desktop/resources/video/speak.mjs` (shipped as `resources/video/speak.mjs`, `extraResources`). oIDE copies it
into the video agent's scratch folder as `tools/speak.mjs` and **never runs it itself**. The agent runs it there after
`npm install kokoro-js`:

```sh
node tools/speak.mjs --voice af_heart --speed 1 --in video/voiceover.json --out video/project/public/voice
```

- Input: a JSON array of `{ "id": "intro", "text": "..." }`, one line per scene. An id is letters, digits, `-` and `_`
  (it names the file) and unique.
- Output: `<out>/<id>.wav` per line (16-bit mono PCM, 24 kHz), and `<out>/timings.json`:
  `{ "voice", "speed", "clips": [{ "id", "file", "seconds" }], "totalSeconds" }`, so scenes can be timed to the speech.
- Each line is spoken sentence by sentence (Kokoro reads at most ~510 phoneme tokens at once) with 0.12 s between
  sentences; a clip that would clip is scaled down to just under full scale.
- The model loads once per run, on the CPU (`device: 'cpu'`, `dtype: 'q8'`). The first run downloads the weights from
  Hugging Face into `.cache/kokoro` in the scratch folder. That download and npm are its only network use.
- Voices and speeds are only those of the catalogue: its `VOICES` and `SPEEDS` repeat the protocol's lists (the
  helper runs without oIDE's packages) and `test/video-voices.test.ts` keeps them equal.
- On failure it prints one sentence on stderr and exits non-zero: 2 for usage (unknown voice or speed, bad input),
  1 otherwise (kokoro-js not installed, model download failed: "check the network connection and run again").

## The bundled samples

`apps/desktop/src/renderer/src/assets/voice-samples/<id>.ogg`: the sample sentence in every catalogue voice at speed 1,
Ogg Opus, mono, 32 kbit/s; about 108 KB for all ten (budget: 600 KB). The voice picker of the export dialog plays them.

They are made by `pnpm voice-samples` (`tools/voice-samples/generate.mjs`), a developer tool that oIDE never runs. It
does what the video agent does: installs `kokoro-js@1.2.1` in a scratch folder (the OS temp folder, or `--scratch
<dir>`), copies `speak.mjs` there, runs it per voice, then encodes each WAV with `ffmpeg` (from `PATH`, or the
`FFMPEG` environment variable) and deletes samples of voices no longer in the catalogue. It needs Node.js 22.18 or later
(it imports the protocol's TypeScript source) and the network on its first run. **Re-run it whenever the catalogue or
the sample sentence changes**, and commit the result.

The 2026-12-12 samples were checked three ways: each was transcribed with Whisper tiny (all ten came back word for
word) and decoded with ffmpeg; their median pitch matched the labelled gender (female 176-203 Hz, male 112-149 Hz,
except Nicole's soft, breathy voice at about 141 Hz); and the product owner listened to Heart, Emma, George and Nicole
and confirmed each sounds like natural speech in the named accent and gender, not an OS voice. Repeat the listening
check whenever the catalogue changes.

## Guarantees and tests

- `test/video-voices.test.ts`: one `<id>.ogg` per catalogue voice and nothing else in the folder, each starting with
  `OggS` and an Opus header, under 600 KB together; `speak.mjs` run against a stubbed `kokoro-js` (no model, no
  network) writes one WAV per line and a positive duration for each in `timings.json`, loads the model once on the CPU
  with its cache in the scratch folder, and fails with one line for an unknown voice (before loading anything), an
  unknown speed, bad input, a failed download or a missing `kokoro-js`.
- The same file fails if any source under `apps/desktop/src`, `packages/*/src` or `extensions/` imports `kokoro-js`,
  transformers.js or ONNX Runtime, or if a workspace `package.json` depends on one: only the video agent runs
  `speak.mjs`, and oIDE calls no TTS service. oIDE's own voice ([voice out](voice-out.md), ADR 0061) runs Kokoro
  through sherpa-onnx, the engine voice in ships, in its voice helper process, with these same ten voices.
- `packages/protocol/src/video-voices.test.ts`: ids match their accent and gender, both accents and genders are
  offered, the Zod schemas accept exactly the catalogue.
- No telemetry: nothing here runs inside oIDE. The export dialog that plays the samples adds its own events.

## Licence

Kokoro-82M and `kokoro-js` are Apache-2.0. Neither ships with oIDE, but the samples are the model's output, so both are
credited in `THIRD_PARTY_NOTICES.md` ("Voice samples and the video voice-over", from `tools/licenses/voices.mjs`, with
the Apache-2.0 text in `tools/licenses/texts/kokoro-Apache-2.0.txt`).
