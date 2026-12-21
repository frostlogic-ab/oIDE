import { existsSync, mkdtempSync, rmSync, readFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KOKORO_MODEL, KOKORO_SPEAKER_IDS } from '@oide/protocol';
import { inflectionsFile } from './kokoro-text.js';
import { loadKokoro, type KokoroPaths } from './kokoro.js';

/**
 * The real Kokoro engine (sherpa-onnx), only when `OIDE_TTS_MODEL_DIR` points at a folder with the model's files
 * (`KOKORO_MODEL.files`): tests never download a model.
 */
const DIR = process.env.OIDE_TTS_MODEL_DIR;
const have = !!DIR && KOKORO_MODEL.files.every((f) => existsSync(join(DIR, f.name)));

describe.skipIf(!have)('Kokoro through sherpa-onnx (OIDE_TTS_MODEL_DIR)', () => {
  it('writes the inflections lexicon once and speaks a line with a derived word', { timeout: 60_000 }, async () => {
    // A copy of the folder, so the derived lexicon is written fresh.
    const dir = mkdtempSync(join(tmpdir(), 'oide-kokoro-'));
    try {
      for (const f of KOKORO_MODEL.files) copyFileSync(join(DIR!, f.name), join(dir, f.name));
      const at = (role: string) => join(dir, KOKORO_MODEL.files.find((f) => f.role === role)!.name);
      const paths: KokoroPaths = { model: at('model'), voices: at('voices'), tokens: at('tokens'), lexicons: { us: at('lexicon-us'), gb: at('lexicon-gb') }, dir };
      const tts = await loadKokoro(paths, 'us');
      expect(readFileSync(join(dir, inflectionsFile('us')), 'utf8')).toMatch(/^created k ɹ i ˈ A ɾ ᵻ d$/m);
      const plain = await tts.synthesize('I have the design.', KOKORO_SPEAKER_IDS.af_heart, 1);
      // "created" is not in Kokoro's lexicon: without the derived one it would be skipped, and the line shorter.
      const derived = await tts.synthesize('I have created the design.', KOKORO_SPEAKER_IDS.af_heart, 1);
      expect(plain.sampleRate).toBe(24_000);
      expect(derived.samples.length).toBeGreaterThan(plain.samples.length + 0.25 * 24_000);
      expect(derived.samples.some((x) => Math.abs(x) > 0.05)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
