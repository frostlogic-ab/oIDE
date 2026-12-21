import { readFile, rename, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { inflectionsFile, lexiconInflections, parseLexicon, type LexiconAccent } from './kokoro-text.js';

/**
 * The Kokoro voice (voice out, ADR 0061): Kokoro-82M v1.0 through sherpa-onnx (`sherpa-onnx-node`, the engine voice in
 * already ships). It runs in the voice helper process (tts-worker.ts), never in main, and loads the model once per
 * accent. Loaded with `require` at run time, so a computer without a prebuild for its platform only loses voice.
 */

export interface KokoroPaths {
  model: string;
  voices: string;
  tokens: string;
  lexicons: Record<LexiconAccent, string>;
  /** The model's folder: the derived inflections lexicon is written here. */
  dir: string;
}

/** What the voice service needs of the engine: text in, 24 kHz mono samples out. */
export interface Synthesizer {
  synthesize(text: string, speaker: number, speed: number): Promise<{ samples: Float32Array; sampleRate: number }>;
}

interface OfflineTts {
  sampleRate: number;
  /**
   * `enableExternalBuffer: false` is required: by default the engine returns its samples in an external buffer, which
   * Electron's V8 memory cage forbids. It then fails every line with only "TTS settlement failed" (plain Node is fine).
   */
  generateAsync(req: { text: string; sid: number; speed: number; enableExternalBuffer: false }): Promise<{ samples: Float32Array; sampleRate: number }>;
}
interface SherpaTtsModule {
  OfflineTts: { createAsync(config: unknown): Promise<OfflineTts> };
}

/**
 * Write the accent's derived inflections lexicon next to the model unless it is there (kokoro-text.ts): Kokoro's
 * lexicons lack many plural, past and -ing forms, and sherpa-onnx skips a word it cannot find.
 */
export async function ensureInflections(paths: KokoroPaths, accent: LexiconAccent): Promise<string> {
  const target = join(paths.dir, inflectionsFile(accent));
  if ((await stat(target).catch(() => undefined))?.isFile()) return target;
  const lex = parseLexicon(await readFile(paths.lexicons[accent], 'utf8'));
  const part = `${target}.part`;
  await writeFile(part, `${lexiconInflections(lex, accent).join('\n')}\n`, 'utf8');
  await rename(part, target);
  return target;
}

/** Load Kokoro for one accent's lexicon; `threads` CPU threads per line (2 keeps the rest of the computer responsive). */
export async function loadKokoro(paths: KokoroPaths, accent: LexiconAccent, threads = 2): Promise<Synthesizer> {
  const extra = await ensureInflections(paths, accent);
  const sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as SherpaTtsModule;
  const tts = await sherpa.OfflineTts.createAsync({
    model: {
      // The accent's own lexicon first: its entries win over the derived ones.
      kokoro: { model: paths.model, voices: paths.voices, tokens: paths.tokens, lexicon: `${paths.lexicons[accent]},${extra}` },
      numThreads: threads,
      provider: 'cpu',
      debug: 0,
    },
    maxNumSentences: 1,
  });
  return {
    async synthesize(text, speaker, speed) {
      const out = await tts.generateAsync({ text, sid: speaker, speed, enableExternalBuffer: false });
      return { samples: out.samples, sampleRate: out.sampleRate || tts.sampleRate };
    },
  };
}
