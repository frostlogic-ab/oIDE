#!/usr/bin/env node
// Renders the bundled voice samples of the video export's voice picker (wiki video-voices.md). Developer tool only:
// oIDE never runs it, and its output is committed.
//
//   pnpm voice-samples [--scratch <dir>]
//
// It speaks VIDEO_VOICE_SAMPLE_TEXT in every voice of VIDEO_VOICES (packages/protocol/src/video-voices.ts) at speed 1,
// the same way the video agent does: it installs kokoro-js into a scratch folder (the OS temp folder by default), copies
// apps/desktop/resources/video/speak.mjs there and runs it, then encodes each WAV as Ogg Opus with ffmpeg (from PATH,
// or the FFMPEG environment variable) into apps/desktop/src/renderer/src/assets/voice-samples/<id>.ogg. Samples of
// voices no longer in the catalogue are deleted. Re-run it whenever the catalogue or the sample sentence changes.
// Needs Node.js 22.18 or later (it imports the protocol's TypeScript source) and the network on first run (npm and the
// model download from Hugging Face).

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SPEAK = join(ROOT, 'apps', 'desktop', 'resources', 'video', 'speak.mjs');
const OUT_DIR = join(ROOT, 'apps', 'desktop', 'src', 'renderer', 'src', 'assets', 'voice-samples');
/** The kokoro-js release the samples are made with (keep in step with the version noted in wiki video-voices.md). */
const KOKORO_JS = 'kokoro-js@1.2.1';
/** Budget for all samples together; the voice picker bundles every one of them. */
const MAX_TOTAL_BYTES = 600 * 1024;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', shell: process.platform === 'win32' && cmd === 'npm', ...opts });
  if (r.error) fail(`Could not run ${cmd} (${r.error.code ?? r.error.message}).`);
  if (r.status !== 0) fail(`${cmd} ${args[0]} failed:\n${(r.stderr || r.stdout).trim()}`);
  return r.stdout;
}

const argv = process.argv.slice(2);
const scratchAt = argv.indexOf('--scratch');
const scratch = resolve(scratchAt >= 0 && argv[scratchAt + 1] ? argv[scratchAt + 1] : join(tmpdir(), 'oide-voice-samples'));
const ffmpeg = process.env.FFMPEG || 'ffmpeg';

const { VIDEO_VOICES, VIDEO_VOICE_SAMPLE_TEXT } = await import(pathToFileURL(join(ROOT, 'packages', 'protocol', 'src', 'video-voices.ts')).href).catch((err) =>
  fail(`Could not import video-voices.ts (${err.message}); this tool needs Node.js 22.18 or later.`),
);

run(ffmpeg, ['-hide_banner', '-version']);

mkdirSync(join(scratch, 'tools'), { recursive: true });
if (!existsSync(join(scratch, 'package.json'))) writeFileSync(join(scratch, 'package.json'), '{ "private": true, "type": "module" }\n');
if (!existsSync(join(scratch, 'node_modules', 'kokoro-js'))) {
  console.log(`Installing ${KOKORO_JS} into ${scratch} …`);
  run('npm', ['install', '--no-audit', '--no-fund', KOKORO_JS], { cwd: scratch });
}
copyFileSync(SPEAK, join(scratch, 'tools', 'speak.mjs'));
writeFileSync(join(scratch, 'sample.json'), JSON.stringify([{ id: 'sample', text: VIDEO_VOICE_SAMPLE_TEXT }]) + '\n');

mkdirSync(OUT_DIR, { recursive: true });
const wanted = new Set(VIDEO_VOICES.map((v) => `${v.id}.ogg`));
for (const f of readdirSync(OUT_DIR)) if (!wanted.has(f)) rmSync(join(OUT_DIR, f), { force: true });

let total = 0;
for (const voice of VIDEO_VOICES) {
  const wavDir = join(scratch, 'wav', voice.id);
  run(process.execPath, [join('tools', 'speak.mjs'), '--voice', voice.id, '--speed', '1', '--in', 'sample.json', '--out', wavDir], { cwd: scratch });
  const out = join(OUT_DIR, `${voice.id}.ogg`);
  // Mono Opus at 32 kbit/s, tuned for speech, with no encoder tags so a re-run changes only what really changed.
  run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', join(wavDir, 'sample.wav'), '-map_metadata', '-1', '-ac', '1', '-c:a', 'libopus', '-b:a', '32k', '-application', 'voip', '-fflags', '+bitexact', '-flags:a', '+bitexact', out]);
  const size = statSync(out).size;
  total += size;
  console.log(`  ${voice.id.padEnd(12)} ${voice.label.padEnd(9)} ${(size / 1024).toFixed(1)} KB`);
}
console.log(`Wrote ${VIDEO_VOICES.length} samples (${(total / 1024).toFixed(1)} KB) to ${OUT_DIR}.`);
if (total > MAX_TOTAL_BYTES) fail(`The samples take ${(total / 1024).toFixed(0)} KB, over the ${MAX_TOTAL_BYTES / 1024} KB budget; lower the bitrate.`);
