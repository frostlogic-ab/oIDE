#!/usr/bin/env node
// Proves that the built app can speak: fetches the pinned Kokoro voice model and runs apps/desktop/e2e/voice-engine.spec.ts,
// which speaks a line in a real Electron utility process. The release workflow runs it on every OS before packaging
// (docs/wiki/pages/release-pipeline.md). Build the desktop app first.
//
//   node tools/voice-check/run.mjs [--dir <folder>]
//
// The model comes from the app's own downloader (TtsModelStore) and the app's own list (KOKORO_MODEL): there is no second
// list of URLs or checksums. It goes to <folder>/kokoro-v1, where a later run finds it again, or without --dir to a
// temporary folder that is deleted afterwards. Exits 1 when a file does not match its checksum, when the spec fails, and
// when the spec did not run: a skipped test is how oIDE 1.10.0 shipped without a voice.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

const DESKTOP = resolve(import.meta.dirname, '..', '..', 'apps', 'desktop');
const SPEC = 'e2e/voice-engine.spec.ts';
/** Resolves packages as the desktop app does. */
const desktopRequire = createRequire(join(DESKTOP, 'package.json'));

/** Why a Playwright JSON report does not prove that the voice spoke, or undefined when it does. */
export function reportProblem(report) {
  const { expected = 0, skipped = 0, unexpected = 0, flaky = 0 } = report?.stats ?? {};
  if (unexpected || flaky) return `${SPEC} failed.`;
  if (skipped) return `${SPEC} was skipped, so nothing proved that the voice works.`;
  if (!expected) return `${SPEC} ran no test, so nothing proved that the voice works.`;
  return undefined;
}

/** The files in `dir` that are missing or do not match their pinned size and SHA-256. */
export async function badFiles(dir, files) {
  const bad = [];
  for (const f of files) {
    const path = join(dir, f.name);
    const hash = createHash('sha256');
    let bytes = 0;
    if (existsSync(path)) {
      await pipeline(createReadStream(path), async (chunks) => {
        for await (const c of chunks) {
          hash.update(c);
          bytes += c.length;
        }
      });
    }
    if (bytes !== f.bytes || hash.digest('hex') !== f.sha256) bad.push(f.name);
  }
  return bad;
}

/** Downloads what is missing in `dir`, checks every file and returns the model's folder. */
async function fetchModel(dir) {
  // The app's TypeScript source, loaded through the desktop app's own Vite.
  const { createServer } = await import(pathToFileURL(desktopRequire.resolve('vite')).href);
  const vite = await createServer({
    root: DESKTOP,
    configFile: false,
    appType: 'custom',
    logLevel: 'error',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  try {
    const { TtsModelStore } = await vite.ssrLoadModule('/src/main/voice/tts-model.ts');
    const { KOKORO_MODEL } = await vite.ssrLoadModule('@oide/protocol');
    const store = new TtsModelStore({ dir, emit: () => undefined });
    console.log(`Kokoro voice model (${Math.round(KOKORO_MODEL.bytes / 1e6)} MB) in ${store.paths().dir}`);
    await store.download();
    // The downloader trusts a file that is already there at its size; this check does not.
    const bad = await badFiles(store.paths().dir, KOKORO_MODEL.files);
    if (bad.length) throw new Error(`${bad.join(', ')} did not match its checksum`);
    console.log(`${KOKORO_MODEL.files.length} files match their pinned SHA-256.`);
    return store.paths().dir;
  } finally {
    await vite.close();
  }
}

function runSpec(modelDir, reportFile) {
  // On a fresh install this downloads the Electron binary; otherwise the download eats into the app's launch timeout.
  desktopRequire('electron');
  const cli = desktopRequire.resolve('@playwright/test/cli');
  // No retries: a voice that speaks only on the second try is a failure here.
  const r = spawnSync(process.execPath, [cli, 'test', SPEC, '--retries=0', '--reporter=list,json'], {
    cwd: DESKTOP,
    stdio: 'inherit',
    env: { ...process.env, OIDE_TTS_MODEL_DIR: modelDir, PLAYWRIGHT_JSON_OUTPUT_FILE: reportFile },
  });
  if (r.error) throw r.error;
  const problem = existsSync(reportFile) ? reportProblem(JSON.parse(readFileSync(reportFile, 'utf8'))) : `${SPEC} left no report.`;
  if (problem) throw new Error(problem);
  if (r.status !== 0) throw new Error(`Playwright exited with code ${r.status}.`);
}

async function main() {
  const at = process.argv.indexOf('--dir');
  if (at >= 0 && !process.argv[at + 1]) throw new Error('usage: run.mjs [--dir <folder>]');
  const temp = mkdtempSync(join(tmpdir(), 'oide-voice-check-'));
  try {
    const modelDir = await fetchModel(at >= 0 ? resolve(process.argv[at + 1]) : temp);
    runSpec(modelDir, join(temp, 'report.json'));
    console.log('The built app speaks in Electron.');
  } finally {
    rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch((err) => {
    console.log(`::error::Voice check: ${err?.message ?? err}`);
    process.exitCode = 1;
  });
}
