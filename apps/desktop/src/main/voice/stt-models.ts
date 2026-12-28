import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { STT_MODELS, sttModelFileUrl, type OrchestratorSttModel, type SttModelInfo, type VoiceModelDownloadSource, type VoiceModelStatus } from '@oide/protocol';
import type { SttModelPaths } from './sherpa.js';

/**
 * The speech models on this computer (ADR 0060): `<userData>/voice/stt/<model>/`. A model downloads once, on the
 * person's click, from its pinned Hugging Face revision; each file goes to `<name>.part`, is checked against its
 * SHA-256 and size, and only then takes its name. A model counts as installed when every file is there at its size.
 * Downloads only: nothing is ever uploaded.
 */

export type DownloadOutcome = 'done' | 'failed' | 'cancelled';

export interface SttModelStoreDeps {
  /** `<userData>/voice/stt`. */
  dir: string;
  fetch?: typeof fetch;
  /** A model's status changed (download progress, installed, failed). */
  emit(status: VoiceModelStatus): void;
  track?(props: { model: OrchestratorSttModel; outcome: DownloadOutcome; source: VoiceModelDownloadSource }): void;
  /** Progress events at most this often (default 250 ms). */
  progressMs?: number;
  now?(): number;
  /** E2E only (`scriptedStt`): a scripted transcriber stands in, so every model counts as installed. */
  assumeInstalled?: boolean;
}

interface Running {
  model: OrchestratorSttModel;
  source: VoiceModelDownloadSource;
  received: number;
  abort: AbortController;
  done: Promise<void>;
}

export class SttModelStore {
  private running: Running | undefined;
  private readonly installed = new Set<OrchestratorSttModel>();
  private readonly errors = new Map<OrchestratorSttModel, string>();

  constructor(private readonly d: SttModelStoreDeps) {}

  paths(id: OrchestratorSttModel): SttModelPaths {
    const m = STT_MODELS[id];
    const at = (role: 'encoder' | 'decoder' | 'tokens') => join(this.d.dir, id, m.files.find((f) => f.role === role)!.name);
    return { encoder: at('encoder'), decoder: at('decoder'), tokens: at('tokens') };
  }

  /** Every file of the model is on disk at its size (checked once per run, then remembered). */
  async isInstalled(id: OrchestratorSttModel): Promise<boolean> {
    if (this.d.assumeInstalled || this.installed.has(id)) return true;
    const m = STT_MODELS[id];
    for (const f of m.files) {
      const s = await stat(join(this.d.dir, id, f.name)).catch(() => undefined);
      if (!s || s.size !== f.bytes) return false;
    }
    this.installed.add(id);
    return true;
  }

  async status(id: OrchestratorSttModel): Promise<VoiceModelStatus> {
    const m = STT_MODELS[id];
    const r = this.running?.model === id ? this.running : undefined;
    const error = this.errors.get(id);
    return {
      model: id,
      label: m.label,
      bytes: m.bytes,
      installed: await this.isInstalled(id),
      ...(r ? { download: { received: r.received, total: m.bytes } } : {}),
      ...(error ? { error } : {}),
    };
  }

  /**
   * Download the model (one download at a time; a second call for the same model waits for the first). `source`: where
   * the click came from (telemetry).
   */
  download(id: OrchestratorSttModel, source: VoiceModelDownloadSource = 'prompt'): Promise<void> {
    if (this.running?.model === id) return this.running.done;
    if (this.running) this.cancel();
    const r: Running = { model: id, source, received: 0, abort: new AbortController(), done: Promise.resolve() };
    this.running = r;
    this.errors.delete(id);
    r.done = this.run(r);
    return r.done;
  }

  /** The download of this model under way, if any: it settles when the model is installed (or the download ends). */
  downloading(id: OrchestratorSttModel): Promise<void> | undefined {
    return this.running?.model === id ? this.running.done : undefined;
  }

  /** Stop the download under way; its partial files are removed. */
  cancel(): void {
    this.running?.abort.abort();
  }

  /** Delete the model's files from this computer (Settings › Orchestrator › Remove). Refused while it downloads. */
  async remove(id: OrchestratorSttModel): Promise<void> {
    if (this.running?.model === id) throw new Error('The speech model is downloading; cancel the download first.');
    this.errors.delete(id);
    try {
      await rm(join(this.d.dir, id), { recursive: true, force: true });
    } finally {
      // After the files: a check that was under way (a progress event's) may have remembered them just now.
      this.installed.delete(id);
    }
    await this.emitStatus(id);
  }

  private async run(r: Running): Promise<void> {
    const m = STT_MODELS[r.model];
    const folder = join(this.d.dir, r.model);
    let outcome: DownloadOutcome = 'done';
    try {
      await mkdir(folder, { recursive: true });
      await this.emitStatus(r.model);
      for (const f of m.files) {
        const target = join(folder, f.name);
        const s = await stat(target).catch(() => undefined);
        if (s?.size === f.bytes) {
          r.received += f.bytes;
          continue;
        }
        await this.fetchFile(r, m, f, target);
      }
      this.installed.add(r.model);
    } catch (err) {
      outcome = r.abort.signal.aborted ? 'cancelled' : 'failed';
      if (outcome === 'failed') this.errors.set(r.model, `The speech model did not download: ${String((err as Error)?.message ?? err).slice(0, 300)}`);
      await Promise.all(m.files.map((f) => rm(join(folder, `${f.name}.part`), { force: true }).catch(() => undefined)));
      if (outcome === 'failed') throw err;
    } finally {
      if (this.running === r) this.running = undefined;
      this.d.track?.({ model: r.model, outcome, source: r.source });
      await this.emitStatus(r.model);
    }
  }

  private async fetchFile(r: Running, m: SttModelInfo, f: SttModelInfo['files'][number], target: string): Promise<void> {
    let lastEmit = 0;
    const base = r.received;
    const now = () => this.d.now?.() ?? Date.now();
    await fetchPinnedFile({ fetch: this.d.fetch ?? fetch, url: sttModelFileUrl(m, f), file: f, target, signal: r.abort.signal }, (bytes) => {
      r.received = base + bytes;
      if (now() - lastEmit >= (this.d.progressMs ?? 250)) {
        lastEmit = now();
        void this.emitStatus(r.model);
      }
    });
  }

  private async emitStatus(id: OrchestratorSttModel): Promise<void> {
    this.d.emit(await this.status(id));
  }
}

/**
 * Download one pinned model file to `<target>.part`, check its size and SHA-256, then give it its name. `onBytes`
 * gets the bytes received so far. Shared by the speech-to-text models and the Kokoro voice (voice out).
 */
export async function fetchPinnedFile(
  o: { fetch: typeof fetch; url: string; file: { name: string; bytes: number; sha256: string }; target: string; signal: AbortSignal },
  onBytes: (received: number) => void,
): Promise<void> {
  const part = `${o.target}.part`;
  const res = await o.fetch(o.url, { signal: o.signal, redirect: 'follow' });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${o.file.name}`);
  const hash = createHash('sha256');
  let bytes = 0;
  const body = Readable.fromWeb(res.body as never);
  body.on('data', (chunk: Buffer) => {
    hash.update(chunk);
    bytes += chunk.length;
    onBytes(bytes);
  });
  await pipeline(body, createWriteStream(part), { signal: o.signal });
  const sha = hash.digest('hex');
  if (bytes !== o.file.bytes || sha !== o.file.sha256) throw new Error(`${o.file.name} did not match its checksum`);
  await rename(part, o.target);
}
