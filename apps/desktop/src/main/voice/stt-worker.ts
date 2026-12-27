/**
 * Entry of oIDE's speech helper process (Electron `utilityProcess`, bundled as `out/main/stt-worker.js`; a plain Node
 * child process in web mode, `out/server/stt-worker.js`; ADR 0060). It loads the Whisper model once and turns audio
 * into text for main's voice service. Audio arrives as samples in memory and is never written anywhere; text goes back
 * to main only.
 */
import { sttLanguageOrEnglish } from '@oide/protocol';
import { loadWhisper, type SttModelPaths, type Transcriber } from './sherpa.js';
import type { SttReply, SttRequest } from './stt-engine.js';

interface ParentPortLike {
  postMessage(msg: unknown): void;
  on(event: 'message', cb: (e: { data: unknown }) => void): void;
}

const pp = (process as unknown as { parentPort?: ParentPortLike }).parentPort;
const send = (m: SttReply) => {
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

let engine: { key: string; t: Promise<Transcriber> } | undefined;

function isPaths(p: unknown): p is SttModelPaths {
  const x = p as Partial<SttModelPaths> | null;
  return !!x && typeof x.encoder === 'string' && typeof x.decoder === 'string' && typeof x.tokens === 'string';
}

onMessage((raw) => {
  const m = raw as Partial<SttRequest> | null;
  if (!m || typeof m.id !== 'number') return;
  const id = m.id;
  const fail = (err: unknown) => send({ id, ok: false, error: String((err as Error)?.message ?? err).slice(0, 500) });
  if (m.type === 'load' && isPaths(m.paths)) {
    const key = JSON.stringify(m.paths);
    if (engine?.key !== key) engine = { key, t: loadWhisper(m.paths, typeof m.threads === 'number' ? m.threads : 2) };
    engine.t.then(
      () => send({ id, ok: true, text: '' }),
      (err: unknown) => {
        engine = undefined;
        fail(err);
      },
    );
    return;
  }
  if (m.type === 'transcribe') {
    const samples = m.samples instanceof Float32Array ? m.samples : Array.isArray(m.samples) ? Float32Array.from(m.samples as number[]) : undefined;
    if (!engine || !samples) return fail(new Error('The speech model is not loaded.'));
    const language = sttLanguageOrEnglish(m.language);
    const limit = typeof m.maxTokensPerSecond === 'number' && m.maxTokensPerSecond > 0 ? m.maxTokensPerSecond : undefined;
    const started = Date.now();
    engine.t
      .then((t) => t.transcribe(samples, language, limit))
      .then(
        (text) => send({ id, ok: true, text, ms: Date.now() - started }),
        (err: unknown) => fail(err),
      );
  }
});
