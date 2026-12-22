import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { KOKORO_MODEL, KOKORO_SPEAKER_IDS } from '@oide/protocol';
import type { TtsReply, TtsRequest } from '../src/main/voice/tts-engine';
import { TtsModelStore } from '../src/main/voice/tts-model';
import { launchApp } from './app';

/**
 * The real Kokoro engine in a real Electron `utilityProcess` (wiki voice-out.md). Plain Node is not enough: oIDE
 * 1.10.0 shipped a voice that worked there and failed every line in Electron. Skipped unless `OIDE_TTS_MODEL_DIR`
 * holds every file of `KOKORO_MODEL`, so ordinary e2e runs download nothing. The release workflow runs it on every
 * OS through tools/voice-check/run.mjs, which fetches the files and fails when this spec was skipped.
 */
const DIR = process.env.OIDE_TTS_MODEL_DIR;
const have = !!DIR && KOKORO_MODEL.files.every((f) => existsSync(join(DIR, f.name)));
const WORKER = resolve(import.meta.dirname, '../out/main/tts-worker.js');

test('the bundled voice helper speaks with the real Kokoro model in Electron', async () => {
  test.skip(!have, 'OIDE_TTS_MODEL_DIR does not hold the Kokoro model');
  // Copying the model, deriving the lexicon and loading the engine on a slow runner.
  test.setTimeout(300_000);
  const root = mkdtempSync(join(tmpdir(), 'oide-voice-engine-'));
  // The app's own file layout. A copy: the helper writes the derived lexicon next to the model.
  const paths = new TtsModelStore({ dir: root, emit: () => undefined }).paths();
  try {
    mkdirSync(paths.dir, { recursive: true });
    for (const f of KOKORO_MODEL.files) copyFileSync(join(DIR!, f.name), join(paths.dir, f.name));
    const load: TtsRequest = { id: 1, type: 'load', paths, accent: 'us' };
    const speak: TtsRequest = { id: 2, type: 'synthesize', text: 'I have created the design.', speaker: KOKORO_SPEAKER_IDS.af_heart, speed: 1 };
    const { app, close } = await launchApp();
    try {
      // Runs in the app's main process. Only a summary of the samples comes back to the test.
      const spoken = await app.evaluate(
        async ({ utilityProcess }, { worker, requests }) => {
          const child = utilityProcess.fork(worker, [], { serviceName: 'oIDE voice', stdio: 'ignore' });
          const ask = (req: TtsRequest) =>
            new Promise<TtsReply>((done, fail) => {
              child.once('exit', (code) => fail(new Error(`The voice helper exited (code ${code}) on "${req.type}".`)));
              child.on('message', (m: TtsReply) => {
                if (m.id === req.id) done(m);
              });
              child.postMessage(req);
            });
          try {
            let last: TtsReply | undefined;
            for (const req of requests) {
              last = await ask(req);
              if (!last.ok) return { error: `${req.type}: ${last.error}` };
            }
            const { samples, sampleRate } = last as Extract<TtsReply, { ok: true }>;
            return {
              sampleRate,
              isFloat32: samples instanceof Float32Array,
              seconds: (samples?.length ?? 0) / (sampleRate ?? 1),
              peak: (samples ?? new Float32Array(0)).reduce((max, x) => Math.max(max, Math.abs(x)), 0),
            };
          } finally {
            child.kill();
          }
        },
        { worker: WORKER, requests: [load, speak] },
      );
      expect(spoken).not.toHaveProperty('error');
      expect(spoken).toMatchObject({ sampleRate: 24_000, isFloat32: true });
      // A short spoken sentence, not a click and not silence.
      expect(spoken.seconds).toBeGreaterThan(1);
      expect(spoken.seconds).toBeLessThan(10);
      expect(spoken.peak).toBeGreaterThan(0.05);
    } finally {
      await close();
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
});
