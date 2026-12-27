import type { SttLanguage } from '@oide/protocol';
import { forkNodeHelper } from './node-helper.js';
import type { SttModelPaths, Transcriber } from './sherpa.js';

/**
 * Main's side of the speech helper process (stt-worker.ts, ADR 0060): one helper, started on the first utterance,
 * holding one loaded model, stopped after `idleMs` without work (the model's memory goes with it). A helper that
 * exits fails what it was doing; the next utterance starts another.
 */

export type SttRequest =
  | { id: number; type: 'load'; paths: SttModelPaths; threads?: number }
  | { id: number; type: 'transcribe'; samples: Float32Array; language: SttLanguage; maxTokensPerSecond?: number };

export type SttReply = { id: number; ok: true; text: string; ms?: number } | { id: number; ok: false; error: string };

/** A running helper: Electron's `utilityProcess.fork` or a plain Node child process (structural, no Electron import). */
export interface SttHelper {
  postMessage(msg: SttRequest): void;
  onMessage(cb: (msg: unknown) => void): void;
  /** `reason` when there is no exit code: a signal, or why it did not start. */
  onExit(cb: (code: number | null, reason?: string) => void): void;
  kill(): void;
}
export type ForkSttHelper = () => SttHelper;

/** Structural type of Electron's `utilityProcess` module. */
export interface SttUtilityProcessLike {
  fork(
    modulePath: string,
    args?: string[],
    options?: { serviceName?: string; stdio?: 'pipe' | 'ignore' | 'inherit' },
  ): {
    postMessage(message: unknown): void;
    on(event: 'message', cb: (message: unknown) => void): void;
    on(event: 'exit', cb: (code: number) => void): void;
    kill(): boolean;
  };
}

/** Electron: the helper is a `utilityProcess` running the bundled `out/main/stt-worker.js`. */
export function utilityProcessSttHelper(up: SttUtilityProcessLike, entry: string): ForkSttHelper {
  return () => {
    const child = up.fork(entry, [], { serviceName: 'oIDE speech to text', stdio: 'ignore' });
    return {
      postMessage: (m) => child.postMessage(m),
      onMessage: (cb) => child.on('message', cb),
      onExit: (cb) => child.on('exit', (code) => cb(code)),
      kill: () => void child.kill(),
    };
  };
}

/** Plain Node (the web server): the helper is a child process running the bundled `out/server/stt-worker.js`. */
export function nodeSttHelper(entry: string, opts?: { execArgv?: string[] }): ForkSttHelper {
  return () => forkNodeHelper<SttRequest>(entry, opts);
}

interface Pending {
  resolve: (r: { text: string; ms?: number }) => void;
  reject: (err: Error) => void;
}

export class SttEngine {
  private helper: SttHelper | undefined;
  private loadedKey: string | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly o: { fork: ForkSttHelper; idleMs?: number; threads?: number; log?: (m: string, d?: unknown) => void }) {}

  /** A transcriber for this model: the helper loads it on first use (or after another model was set). */
  async transcriber(paths: SttModelPaths): Promise<Transcriber> {
    const key = JSON.stringify(paths);
    if (this.loadedKey !== key) {
      await this.request({ id: 0, type: 'load', paths, threads: this.o.threads ?? 2 });
      this.loadedKey = key;
    }
    return {
      transcribe: async (samples, language, maxTokensPerSecond) => {
        if (this.loadedKey !== key) await this.request({ id: 0, type: 'load', paths, threads: this.o.threads ?? 2 }).then(() => (this.loadedKey = key));
        const limit = maxTokensPerSecond === undefined ? {} : { maxTokensPerSecond };
        return (await this.request({ id: 0, type: 'transcribe', samples, language, ...limit })).text;
      },
    };
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
  }

  private request(req: SttRequest): Promise<{ text: string; ms?: number }> {
    if (this.disposed) return Promise.reject(new Error('oIDE is quitting.'));
    const helper = this.ensure();
    const id = this.nextId++;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      helper.postMessage({ ...req, id });
    });
  }

  private ensure(): SttHelper {
    if (this.helper) return this.helper;
    const h = this.o.fork();
    this.helper = h;
    h.onMessage((raw) => {
      const m = raw as Partial<SttReply> | null;
      if (!m || typeof m.id !== 'number') return;
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.ok === true) p.resolve({ text: typeof m.text === 'string' ? m.text : '', ...(typeof m.ms === 'number' ? { ms: m.ms } : {}) });
      else p.reject(new Error(typeof (m as { error?: unknown }).error === 'string' ? (m as { error: string }).error : 'The speech helper failed.'));
      if (!this.pending.size) this.armIdle();
    });
    h.onExit((code, reason) => {
      if (this.helper !== h) return;
      this.helper = undefined;
      this.loadedKey = undefined;
      const err = new Error(`The speech helper exited (${reason ?? `code ${code ?? 'none'}`}).`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      if (code || reason) this.o.log?.('speech helper exited', { code, ...(reason ? { reason } : {}) });
    });
    return h;
  }

  private armIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop(), this.o.idleMs ?? 5 * 60_000);
    this.idleTimer.unref?.();
  }

  private stop(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    const h = this.helper;
    this.helper = undefined;
    this.loadedKey = undefined;
    h?.kill();
    for (const p of this.pending.values()) p.reject(new Error('The speech helper stopped.'));
    this.pending.clear();
  }
}
