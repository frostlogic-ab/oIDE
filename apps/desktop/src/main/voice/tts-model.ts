import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { KOKORO_MODEL, kokoroFileUrl, type KokoroModelFile, type VoiceModelDownloadSource, type VoiceOutModelStatus } from '@oide/protocol';
import { fetchPinnedFile } from './stt-models.js';
import type { KokoroPaths } from './kokoro.js';

/**
 * The Kokoro voice model on this computer (voice out, ADR 0061): `<userData>/voice/tts/kokoro-v1/`. It downloads
 * once, on the person's click, from its pinned Hugging Face revision; each file is checked against its SHA-256 and
 * size before it takes its name, as the speech-to-text models are (stt-models.ts). Downloads only.
 */

export type TtsDownloadOutcome = 'done' | 'failed' | 'cancelled';

export interface TtsModelStoreDeps {
  /** `<userData>/voice/tts`. */
  dir: string;
  fetch?: typeof fetch;
  emit(status: VoiceOutModelStatus): void;
  track?(outcome: TtsDownloadOutcome, source: VoiceModelDownloadSource): void;
  progressMs?: number;
  now?(): number;
}

interface Running {
  source: VoiceModelDownloadSource;
  received: number;
  abort: AbortController;
  done: Promise<void>;
}

export class TtsModelStore {
  private running: Running | undefined;
  private installed = false;
  private error: string | undefined;

  constructor(private readonly d: TtsModelStoreDeps) {}

  private get folder(): string {
    return join(this.d.dir, KOKORO_MODEL.id);
  }

  private at(role: KokoroModelFile['role']): string {
    return join(this.folder, KOKORO_MODEL.files.find((f) => f.role === role)!.name);
  }

  paths(): KokoroPaths {
    return {
      model: this.at('model'),
      voices: this.at('voices'),
      tokens: this.at('tokens'),
      lexicons: { us: this.at('lexicon-us'), gb: this.at('lexicon-gb') },
      dir: this.folder,
    };
  }

  /** Every file is on disk at its size (checked once per run, then remembered). */
  async isInstalled(): Promise<boolean> {
    if (this.installed) return true;
    for (const f of KOKORO_MODEL.files) {
      const s = await stat(join(this.folder, f.name)).catch(() => undefined);
      if (!s || s.size !== f.bytes) return false;
    }
    this.installed = true;
    return true;
  }

  async status(): Promise<VoiceOutModelStatus> {
    const r = this.running;
    return {
      model: KOKORO_MODEL.id,
      label: KOKORO_MODEL.label,
      bytes: KOKORO_MODEL.bytes,
      installed: await this.isInstalled(),
      ...(r ? { download: { received: r.received, total: KOKORO_MODEL.bytes } } : {}),
      ...(this.error ? { error: this.error } : {}),
    };
  }

  /** Download it (a second call while one runs waits for the first). `source`: where the click came from (telemetry). */
  download(source: VoiceModelDownloadSource = 'prompt'): Promise<void> {
    if (this.running) return this.running.done;
    const r: Running = { source, received: 0, abort: new AbortController(), done: Promise.resolve() };
    this.running = r;
    this.error = undefined;
    r.done = this.run(r);
    return r.done;
  }

  /** The download under way, if any: it settles when the model is installed (or the download ends). */
  downloading(): Promise<void> | undefined {
    return this.running?.done;
  }

  cancel(): void {
    this.running?.abort.abort();
  }

  /** Delete the model's files from this computer (Settings › Orchestrator › Remove). Refused while it downloads. */
  async remove(): Promise<void> {
    if (this.running) throw new Error('The voice model is downloading; cancel the download first.');
    this.installed = false;
    this.error = undefined;
    await rm(this.folder, { recursive: true, force: true });
    await this.emitStatus();
  }

  private async run(r: Running): Promise<void> {
    let outcome: TtsDownloadOutcome = 'done';
    const now = () => this.d.now?.() ?? Date.now();
    try {
      await mkdir(this.folder, { recursive: true });
      await this.emitStatus();
      for (const f of KOKORO_MODEL.files) {
        const target = join(this.folder, f.name);
        const s = await stat(target).catch(() => undefined);
        if (s?.size === f.bytes) {
          r.received += f.bytes;
          continue;
        }
        const base = r.received;
        let lastEmit = 0;
        await fetchPinnedFile({ fetch: this.d.fetch ?? fetch, url: kokoroFileUrl(f), file: f, target, signal: r.abort.signal }, (bytes) => {
          r.received = base + bytes;
          if (now() - lastEmit >= (this.d.progressMs ?? 250)) {
            lastEmit = now();
            void this.emitStatus();
          }
        });
      }
      this.installed = true;
    } catch (err) {
      outcome = r.abort.signal.aborted ? 'cancelled' : 'failed';
      if (outcome === 'failed') this.error = `The voice model did not download: ${String((err as Error)?.message ?? err).slice(0, 300)}`;
      await Promise.all(KOKORO_MODEL.files.map((f) => rm(join(this.folder, `${f.name}.part`), { force: true }).catch(() => undefined)));
      if (outcome === 'failed') throw err;
    } finally {
      this.running = undefined;
      this.d.track?.(outcome, r.source);
      await this.emitStatus();
    }
  }

  private async emitStatus(): Promise<void> {
    this.d.emit(await this.status());
  }
}
