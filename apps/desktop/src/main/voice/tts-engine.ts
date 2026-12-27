import type { LexiconAccent } from './kokoro-text.js';
import type { KokoroPaths, Synthesizer } from './kokoro.js';
import { forkNodeHelper } from './node-helper.js';
import type { SttUtilityProcessLike } from './stt-engine.js';

/**
 * Main's side of the voice helper process (tts-worker.ts, voice out, ADR 0061): one long-lived helper holding the
 * Kokoro model, loaded once (not per line), started on the first line and stopped after `idleMs` without work. A
 * helper that exits fails the line it was speaking; the next line starts another.
 */

export type TtsRequest =
  | { id: number; type: 'load'; paths: KokoroPaths; accent: LexiconAccent; threads?: number }
  | { id: number; type: 'synthesize'; text: string; speaker: number; speed: number };

export type TtsReply = { id: number; ok: true; samples?: Float32Array; sampleRate?: number } | { id: number; ok: false; error: string };

export interface TtsHelper {
  postMessage(msg: TtsRequest): void;
  onMessage(cb: (msg: unknown) => void): void;
  /** `reason` when there is no exit code: a signal, or why it did not start. */
  onExit(cb: (code: number | null, reason?: string) => void): void;
  kill(): void;
}
export type ForkTtsHelper = () => TtsHelper;

/** Electron: the helper is a `utilityProcess` running the bundled `out/main/tts-worker.js`. */
export function utilityProcessTtsHelper(up: SttUtilityProcessLike, entry: string): ForkTtsHelper {
  return () => {
    const child = up.fork(entry, [], { serviceName: 'oIDE voice', stdio: 'ignore' });
    return {
      postMessage: (m) => child.postMessage(m),
      onMessage: (cb) => child.on('message', cb),
      onExit: (cb) => child.on('exit', (code) => cb(code)),
      kill: () => void child.kill(),
    };
  };
}

/** Plain Node (the web server): the helper is a child process running the bundled `out/server/tts-worker.js`. */
export function nodeTtsHelper(entry: string, opts?: { execArgv?: string[] }): ForkTtsHelper {
  return () => forkNodeHelper<TtsRequest>(entry, opts);
}

interface Pending {
  resolve: (r: { samples: Float32Array; sampleRate: number }) => void;
  reject: (err: Error) => void;
}

export class TtsEngine {
  private helper: TtsHelper | undefined;
  private loadedKey: string | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly o: { fork: ForkTtsHelper; idleMs?: number; threads?: number; log?: (m: string, d?: unknown) => void }) {}

  /** A synthesizer with Kokoro loaded for this accent (the helper loads it on first use, or after another accent). */
  async synthesizer(paths: KokoroPaths, accent: LexiconAccent): Promise<Synthesizer> {
    const key = JSON.stringify([paths, accent]);
    const load = async () => {
      if (this.loadedKey === key) return;
      await this.request({ id: 0, type: 'load', paths, accent, threads: this.o.threads ?? 2 });
      this.loadedKey = key;
    };
    await load();
    return {
      synthesize: async (text, speaker, speed) => {
        // Checked right before the request: a helper that exited meanwhile is replaced and loads the model first.
        while (this.loadedKey !== key) await load();
        return this.request({ id: 0, type: 'synthesize', text, speaker, speed });
      },
    };
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
  }

  private request(req: TtsRequest): Promise<{ samples: Float32Array; sampleRate: number }> {
    if (this.disposed) return Promise.reject(new Error('oIDE is quitting.'));
    const helper = this.ensure();
    const id = this.nextId++;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      helper.postMessage({ ...req, id });
    });
  }

  private ensure(): TtsHelper {
    if (this.helper) return this.helper;
    const h = this.o.fork();
    this.helper = h;
    h.onMessage((raw) => {
      const m = raw as Partial<TtsReply> | null;
      if (!m || typeof m.id !== 'number') return;
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok === true) {
        const r = m as { samples?: unknown; sampleRate?: unknown };
        const samples = r.samples instanceof Float32Array ? r.samples : Array.isArray(r.samples) ? Float32Array.from(r.samples as number[]) : new Float32Array(0);
        p.resolve({ samples, sampleRate: typeof r.sampleRate === 'number' ? r.sampleRate : 24_000 });
      } else p.reject(new Error(typeof (m as { error?: unknown }).error === 'string' ? (m as { error: string }).error : 'The voice helper failed.'));
      if (!this.pending.size) this.armIdle();
    });
    h.onExit((code, reason) => {
      if (this.helper !== h) return;
      this.helper = undefined;
      this.loadedKey = undefined;
      const err = new Error(`The voice helper exited (${reason ?? `code ${code ?? 'none'}`}).`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      if (code || reason) this.o.log?.('voice helper exited', { code, ...(reason ? { reason } : {}) });
    });
    return h;
  }

  private armIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop(), this.o.idleMs ?? 10 * 60_000);
    this.idleTimer.unref?.();
  }

  private stop(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    const h = this.helper;
    this.helper = undefined;
    this.loadedKey = undefined;
    h?.kill();
    for (const p of this.pending.values()) p.reject(new Error('The voice helper stopped.'));
    this.pending.clear();
  }
}
