/**
 * Entry of oIDE's voice helper process (Electron `utilityProcess`, bundled as `out/main/tts-worker.js`; a plain Node
 * child process in web mode, `out/server/tts-worker.js`; voice out, ADR 0061). It loads Kokoro once and turns the
 * orchestrator's lines into audio for main's voice-out service. Audio goes back to main in memory only; nothing is
 * written but the derived lexicon next to the model.
 */
import type { LexiconAccent } from './kokoro-text.js';
import { loadKokoro, type KokoroPaths, type Synthesizer } from './kokoro.js';
import type { TtsReply, TtsRequest } from './tts-engine.js';

interface ParentPortLike {
  postMessage(msg: unknown): void;
  on(event: 'message', cb: (e: { data: unknown }) => void): void;
}

const pp = (process as unknown as { parentPort?: ParentPortLike }).parentPort;
const send = (m: TtsReply) => {
  if (pp) pp.postMessage(m);
  else if (process.connected) process.send?.(m);
};
const onMessage = (cb: (m: unknown) => void) => {
  if (pp) pp.on('message', (e) => cb(e.data));
  else {
    process.on('disconnect', () => process.exit(0));
    process.on('message', cb);
  }
};

let engine: { key: string; s: Promise<Synthesizer> } | undefined;

function isPaths(p: unknown): p is KokoroPaths {
  const x = p as Partial<KokoroPaths> | null;
  return !!x && typeof x.model === 'string' && typeof x.voices === 'string' && typeof x.tokens === 'string' && typeof x.dir === 'string' && typeof x.lexicons?.us === 'string' && typeof x.lexicons.gb === 'string';
}

onMessage((raw) => {
  const m = raw as Partial<TtsRequest> | null;
  if (!m || typeof m.id !== 'number') return;
  const id = m.id;
  const fail = (err: unknown) => send({ id, ok: false, error: String((err as Error)?.message ?? err).slice(0, 500) });
  if (m.type === 'load' && isPaths(m.paths) && (m.accent === 'us' || m.accent === 'gb')) {
    const accent: LexiconAccent = m.accent;
    const key = JSON.stringify([m.paths, accent]);
    if (engine?.key !== key) engine = { key, s: loadKokoro(m.paths, accent, typeof m.threads === 'number' ? m.threads : 2) };
    engine.s.then(
      () => send({ id, ok: true }),
      (err: unknown) => {
        engine = undefined;
        fail(err);
      },
    );
    return;
  }
  if (m.type === 'synthesize' && typeof m.text === 'string' && typeof m.speaker === 'number' && typeof m.speed === 'number') {
    if (!engine) return fail(new Error('The voice model is not loaded.'));
    const { text, speaker, speed } = m;
    engine.s
      .then((s) => s.synthesize(text, speaker, speed))
      .then(
        (out) => send({ id, ok: true, samples: out.samples, sampleRate: out.sampleRate }),
        (err: unknown) => fail(err),
      );
  }
});
