import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { VIDEO_VOICE_SPEEDS, VIDEO_VOICES } from '../packages/protocol/src/video-voices.js';
// @ts-expect-error plain ESM resource without type declarations
import { SPEEDS, VOICES } from '../apps/desktop/resources/video/speak.mjs';

/** Voices for video export (wiki video-voices.md): the bundled samples, the speak helper, and which TTS packages oIDE never loads. */

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const SAMPLES = join(ROOT, 'apps', 'desktop', 'src', 'renderer', 'src', 'assets', 'voice-samples');
const SPEAK = join(ROOT, 'apps', 'desktop', 'resources', 'video', 'speak.mjs');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('bundled voice samples', () => {
  it('has one Ogg sample per catalogue voice and no other files, under 600 KB together', () => {
    const files = readdirSync(SAMPLES).sort();
    expect(files).toEqual(VIDEO_VOICES.map((v) => `${v.id}.ogg`).sort());
    let total = 0;
    for (const f of files) {
      const bytes = readFileSync(join(SAMPLES, f));
      expect(bytes.subarray(0, 4).toString('latin1'), f).toBe('OggS');
      // The first Ogg page carries the Opus identification header.
      expect(bytes.subarray(28, 36).toString('latin1'), f).toBe('OpusHead');
      total += bytes.length;
    }
    expect(total).toBeLessThan(600 * 1024);
  });
});

describe('speak.mjs (the video agent’s voice-over helper)', () => {
  it('offers exactly the catalogue voices and speeds', () => {
    expect(VOICES).toEqual(VIDEO_VOICES.map((v) => v.id));
    expect(SPEEDS).toEqual([...VIDEO_VOICE_SPEEDS]);
  });

  /** A scratch folder laid out like the video agent's, with kokoro-js and transformers.js stubbed: no model, no network. */
  function scratch({ stub = true } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'oide-speak-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'tools'));
    copyFileSync(SPEAK, join(dir, 'tools', 'speak.mjs'));
    mkdirSync(join(dir, 'video'));
    if (!stub) return dir;
    const pkg = (name: string, code: string) => {
      const at = join(dir, 'node_modules', ...name.split('/'));
      mkdirSync(at, { recursive: true });
      writeFileSync(join(at, 'package.json'), JSON.stringify({ name, type: 'module', exports: './index.js' }));
      writeFileSync(join(at, 'index.js'), code);
    };
    pkg('@huggingface/transformers', 'export const env = { cacheDir: "./default-cache" };\n');
    pkg(
      'kokoro-js',
      `import { appendFileSync } from 'node:fs';
import { env } from '@huggingface/transformers';
const log = (entry) => appendFileSync(process.env.STUB_LOG, JSON.stringify(entry) + '\\n');
export class KokoroTTS {
  static async from_pretrained(model, options) {
    if (process.env.STUB_OFFLINE) throw new TypeError('fetch failed');
    log({ call: 'from_pretrained', model, options, cacheDir: env.cacheDir });
    return new KokoroTTS();
  }
  async generate(text, { voice, speed }) {
    log({ call: 'generate', text, voice, speed });
    const audio = new Float32Array(2400 * text.split(/\\s+/).length);
    for (let i = 0; i < audio.length; i++) audio[i] = 0.5 * Math.sin(i / 10);
    return { audio, sampling_rate: 24000 };
  }
}
`,
    );
    return dir;
  }

  const speak = (dir: string, args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, ['tools/speak.mjs', ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, STUB_LOG: join(dir, 'stub.log'), ...env } });
  const ARGS = ['--voice', 'bf_emma', '--speed', '1.1', '--in', 'video/voiceover.json', '--out', 'video/project/public/voice'];
  const lines = [
    { id: 'intro', text: 'Here is your app.' },
    { id: 'board', text: 'Cards move across the board. Agents pick them up!' },
    { id: 'outro', text: 'Thanks for watching.' },
  ];

  it('writes one WAV per line and timings.json with a positive duration for each', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'video', 'voiceover.json'), JSON.stringify(lines));
    const r = speak(dir, ARGS);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);

    const out = join(dir, 'video', 'project', 'public', 'voice');
    expect(readdirSync(out).sort()).toEqual(['board.wav', 'intro.wav', 'outro.wav', 'timings.json']);
    const timings = JSON.parse(readFileSync(join(out, 'timings.json'), 'utf8'));
    expect(timings).toMatchObject({ voice: 'bf_emma', speed: 1.1 });
    expect(timings.clips.map((c: { id: string; file: string }) => [c.id, c.file])).toEqual(lines.map((l) => [l.id, `${l.id}.wav`]));
    for (const clip of timings.clips) {
      const wav = readFileSync(join(out, clip.file));
      expect(wav.subarray(0, 4).toString('latin1')).toBe('RIFF');
      expect(wav.subarray(8, 12).toString('latin1')).toBe('WAVE');
      const sampleRate = wav.readUInt32LE(24);
      expect(clip.seconds).toBeGreaterThan(0);
      expect(clip.seconds).toBeCloseTo((wav.length - 44) / 2 / sampleRate, 2);
    }
    expect(timings.totalSeconds).toBeCloseTo(
      timings.clips.reduce((n: number, c: { seconds: number }) => n + c.seconds, 0),
      2,
    );

    // The model loads once, on the CPU, with its cache in the scratch folder; a two-sentence line is spoken per sentence.
    const log = readFileSync(join(dir, 'stub.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const loads = log.filter((e) => e.call === 'from_pretrained');
    expect(loads).toHaveLength(1);
    expect(loads[0].model).toMatch(/Kokoro-82M/);
    expect(loads[0].options.device).toBe('cpu');
    expect(relative(dir, loads[0].cacheDir).split(sep)).toEqual(['.cache', 'kokoro']);
    expect(log.filter((e) => e.call === 'generate').map((e) => [e.text, e.voice, e.speed])).toEqual([
      ['Here is your app.', 'bf_emma', 1.1],
      ['Cards move across the board.', 'bf_emma', 1.1],
      ['Agents pick them up!', 'bf_emma', 1.1],
      ['Thanks for watching.', 'bf_emma', 1.1],
    ]);
  });

  const oneLineFailure = (r: ReturnType<typeof speak>) => {
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr.trim().split(/\r?\n/)).toHaveLength(1);
    return r.stderr.trim();
  };

  it('exits non-zero with one line for an unknown voice, before loading the model', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'video', 'voiceover.json'), JSON.stringify(lines));
    const msg = oneLineFailure(speak(dir, ['--voice', 'af_robot', ...ARGS.slice(2)]));
    expect(msg).toMatch(/^Unknown voice "af_robot"; use one of af_heart, /);
    expect(existsSync(join(dir, 'stub.log'))).toBe(false);
    expect(existsSync(join(dir, 'video', 'project'))).toBe(false);
  });

  it('exits non-zero with one line when the model cannot be downloaded', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'video', 'voiceover.json'), JSON.stringify(lines));
    const msg = oneLineFailure(speak(dir, ARGS, { STUB_OFFLINE: '1' }));
    expect(msg).toMatch(/^Could not load the Kokoro voice model \(fetch failed\).*check the network connection/);
  });

  it('exits non-zero with one line for bad input, an unknown speed or a missing kokoro-js', () => {
    const dir = scratch();
    writeFileSync(join(dir, 'video', 'voiceover.json'), JSON.stringify([{ id: '../escape', text: 'Hi.' }]));
    expect(oneLineFailure(speak(dir, ARGS))).toMatch(/needs an "id" of letters, digits/);
    expect(oneLineFailure(speak(dir, ['--speed', '2', ...ARGS.slice(0, 2), ...ARGS.slice(4)]))).toMatch(/^Unknown speed "2"/);

    const bare = scratch({ stub: false });
    writeFileSync(join(bare, 'video', 'voiceover.json'), JSON.stringify(lines));
    expect(oneLineFailure(speak(bare, ARGS))).toMatch(/kokoro-js is not installed here/);
  });
});

describe('no kokoro-js, transformers.js or ONNX Runtime package inside oIDE', () => {
  // Only the video agent runs speak.mjs (kokoro-js), in its own scratch folder. oIDE's own voice (voice out, ADR 0061)
  // runs Kokoro through sherpa-onnx, the engine voice in ships, in its voice helper process: never these packages,
  // and never a cloud TTS service.
  const TTS = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)['"](?:kokoro-js|@huggingface\/transformers|onnxruntime-node|onnxruntime-web|onnxruntime-common)['"]/;
  const ALLOWED = new Set([SPEAK]);
  const SOURCE = /\.(?:[cm]?[jt]sx?)$/;

  function* walk(dir: string): Generator<string> {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!['node_modules', 'dist', 'out', 'release', '.vite'].includes(e.name)) yield* walk(join(dir, e.name));
      } else if (SOURCE.test(e.name)) yield join(dir, e.name);
    }
  }

  it('imports no TTS model package from the app, packages or extensions', () => {
    const roots = [join(ROOT, 'apps', 'desktop', 'src'), join(ROOT, 'apps', 'desktop', 'resources'), join(ROOT, 'extensions'), ...readdirSync(join(ROOT, 'packages')).map((p) => join(ROOT, 'packages', p, 'src'))];
    const offenders: string[] = [];
    for (const root of roots.filter((r) => existsSync(r) && statSync(r).isDirectory())) {
      for (const file of walk(root)) if (!ALLOWED.has(file) && TTS.test(readFileSync(file, 'utf8'))) offenders.push(relative(ROOT, file));
    }
    expect(offenders).toEqual([]);
  });

  it('depends on no TTS model package', () => {
    const manifests = [join(ROOT, 'package.json'), join(ROOT, 'apps', 'desktop', 'package.json'), ...readdirSync(join(ROOT, 'packages')).map((p) => join(ROOT, 'packages', p, 'package.json'))];
    for (const m of manifests.filter((f) => existsSync(f))) {
      const pkg = JSON.parse(readFileSync(m, 'utf8'));
      const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies });
      expect(deps.filter((d) => /^(?:kokoro-js|@huggingface\/transformers|onnxruntime-)/.test(d)), relative(ROOT, m)).toEqual([]);
    }
  });
});
