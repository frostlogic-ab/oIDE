import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scriptedTranscriber } from './index.js';
import { SttModelStore } from './stt-models.js';

/** The e2e-only stand-in for the speech model (`OIDE_E2E_STT`, e2e/orchestrator-design.spec.ts). */
describe('scripted speech-to-text (e2e only)', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('gives its text for audio with speech in it and nothing for quiet', async () => {
    const t = scriptedTranscriber('Create a design for this brief.');
    const quiet = new Float32Array(1600).fill(40 / 32768);
    const speech = Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 4) * 0.3);
    expect(await t.transcribe(quiet, 'en')).toBe('');
    expect(await t.transcribe(speech, 'en')).toBe('Create a design for this brief.');
  });

  it('counts the model as installed with no files on disk only when asked to', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oide-stt-'));
    dirs.push(dir);
    expect(await new SttModelStore({ dir, emit: () => undefined }).isInstalled('whisper-tiny')).toBe(false);
    const scripted = new SttModelStore({ dir, emit: () => undefined, assumeInstalled: true });
    expect(await scripted.isInstalled('whisper-tiny')).toBe(true);
    expect((await scripted.status('whisper-tiny')).installed).toBe(true);
  });
});
