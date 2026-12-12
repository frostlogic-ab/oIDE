#!/usr/bin/env node
// speak.mjs: the voice-over helper of oIDE's video export (wiki video-voices.md).
//
// oIDE copies this file into the video agent's scratch folder as tools/speak.mjs and never runs it itself. The agent
// runs it there, after `npm install kokoro-js`:
//
//   node tools/speak.mjs --voice af_heart --speed 1 --in video/voiceover.json --out video/project/public/voice
//
// --in is a JSON array of { "id": "intro", "text": "..." }, one line per scene. For each line it writes <out>/<id>.wav
// (16-bit mono PCM), and then <out>/timings.json with each clip's length in seconds, so scenes can be timed to the
// speech. The voice is Kokoro-82M (Apache-2.0 weights) through kokoro-js, on the CPU. On first run the model weights
// are downloaded from Hugging Face into .cache/kokoro next to the tools folder; that and npm are its only network
// use. On any failure it prints one sentence on stderr and exits non-zero.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The voices oIDE offers (VIDEO_VOICES in @oide/protocol; a test keeps the two lists equal). */
export const VOICES = ['af_heart', 'af_bella', 'af_nicole', 'am_michael', 'am_fenrir', 'am_puck', 'bf_emma', 'bf_isabella', 'bm_george', 'bm_fable'];
/** The speaking speeds oIDE offers (VIDEO_VOICE_SPEEDS in @oide/protocol). */
export const SPEEDS = [0.9, 1, 1.1];

const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const DTYPE = 'q8';
/** Silence between the sentences of one line, in seconds. */
const SENTENCE_GAP = 0.12;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

class Failure extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

function parseArgs(argv) {
  const args = { voice: 'af_heart', speed: '1', in: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '');
    if (!argv[i].startsWith('--') || !(key in args) || i + 1 >= argv.length) {
      throw new Failure('Usage: node tools/speak.mjs --voice <id> --speed <0.9|1|1.1> --in <lines.json> --out <folder>.', 2);
    }
    args[key] = argv[++i];
  }
  if (!args.in || !args.out) throw new Failure('Both --in <lines.json> and --out <folder> are required.', 2);
  if (!VOICES.includes(args.voice)) throw new Failure(`Unknown voice "${args.voice}"; use one of ${VOICES.join(', ')}.`, 2);
  const speed = Number(args.speed);
  if (!SPEEDS.includes(speed)) throw new Failure(`Unknown speed "${args.speed}"; use one of ${SPEEDS.join(', ')}.`, 2);
  return { voice: args.voice, speed, inFile: resolve(args.in), outDir: resolve(args.out) };
}

function readLines(file) {
  let lines;
  try {
    lines = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Failure(`Could not read ${file} as JSON (${err.code ?? err.message}).`, 2);
  }
  if (!Array.isArray(lines) || lines.length === 0) throw new Failure(`${file} must hold a non-empty JSON array of { "id", "text" } lines.`, 2);
  const seen = new Set();
  for (const [n, line] of lines.entries()) {
    const id = line?.id;
    if (typeof id !== 'string' || !SAFE_ID.test(id)) throw new Failure(`Line ${n + 1} needs an "id" of letters, digits, "-" or "_" (it names the WAV file).`, 2);
    if (seen.has(id)) throw new Failure(`The id "${id}" is used by more than one line.`, 2);
    if (typeof line.text !== 'string' || !line.text.trim()) throw new Failure(`Line "${id}" needs a non-empty "text".`, 2);
    seen.add(id);
  }
  return lines.map((l) => ({ id: l.id, text: l.text.trim() }));
}

/** Kokoro reads at most ~510 phoneme tokens at once, so a long line is spoken sentence by sentence. */
const sentences = (text) => text.split(/(?<=[.!?…])\s+/).filter((s) => s.trim());

async function loadModel(cacheDir) {
  let kokoro;
  try {
    kokoro = await import('kokoro-js');
  } catch {
    throw new Failure('kokoro-js is not installed here; run `npm install kokoro-js` in this folder first.');
  }
  try {
    const { env } = await import('@huggingface/transformers');
    env.cacheDir = cacheDir;
  } catch {
    // An install without a hoisted transformers.js keeps its default cache, which is inside node_modules here.
  }
  try {
    return await kokoro.KokoroTTS.from_pretrained(MODEL, { dtype: DTYPE, device: 'cpu' });
  } catch (err) {
    throw new Failure(`Could not load the Kokoro voice model (${oneLine(err)}); the first run downloads it from Hugging Face, so check the network connection and run again.`);
  }
}

function toWav(samples, sampleRate) {
  // Kokoro's waveform can peak above full scale; scale such a clip down instead of clipping it.
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s) || 0);
  const gain = peak > 0.98 ? 0.98 / peak : 1;
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, (samples[i] || 0) * gain));
    data.writeInt16LE(Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

async function speakLine(tts, text, voice, speed) {
  const parts = [];
  let sampleRate = 24000;
  for (const sentence of sentences(text)) {
    let audio;
    try {
      audio = await tts.generate(sentence, { voice, speed });
    } catch (err) {
      throw new Failure(`Kokoro could not speak "${sentence.slice(0, 60)}" (${oneLine(err)}).`);
    }
    sampleRate = audio.sampling_rate;
    if (parts.length) parts.push(new Float32Array(Math.round(SENTENCE_GAP * sampleRate)));
    parts.push(audio.audio);
  }
  const samples = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    samples.set(p, at);
    at += p.length;
  }
  return { samples, sampleRate };
}

const oneLine = (err) => String(err?.message ?? err).split(/\r?\n/)[0].slice(0, 200);

export async function main(argv = process.argv.slice(2)) {
  const { voice, speed, inFile, outDir } = parseArgs(argv);
  const lines = readLines(inFile);
  const scratch = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const tts = await loadModel(join(scratch, '.cache', 'kokoro'));
  mkdirSync(outDir, { recursive: true });
  const clips = [];
  for (const line of lines) {
    const { samples, sampleRate } = await speakLine(tts, line.text, voice, speed);
    if (samples.length === 0) throw new Failure(`Kokoro returned no audio for line "${line.id}".`);
    const file = `${line.id}.wav`;
    writeFileSync(join(outDir, file), toWav(samples, sampleRate));
    clips.push({ id: line.id, file, seconds: Math.round((samples.length / sampleRate) * 1000) / 1000 });
  }
  const totalSeconds = Math.round(clips.reduce((n, c) => n + c.seconds, 0) * 1000) / 1000;
  writeFileSync(join(outDir, 'timings.json'), JSON.stringify({ voice, speed, clips, totalSeconds }, null, 2) + '\n');
  console.log(`Wrote ${clips.length} clip${clips.length === 1 ? '' : 's'} (${totalSeconds} s) and timings.json to ${outDir}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Failure ? err.message : `speak.mjs failed: ${oneLine(err)}.`);
    process.exit(err instanceof Failure ? err.code : 1);
  });
}
