import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ArtifactMeta, CommandOutput } from '@oide/protocol';
import type { ArtifactStore } from '@oide/store';
import { isReactDesign, previewUrlOf } from './artifact-preview.js';

/**
 * Artifacts grid thumbnails (`artifacts.thumbnail`). Mounting the real preview in every card meant
 * one live, sandboxed page per design (a React design compiles its JSX in the frame) and reading
 * every doc, board and whiteboard whole, each time the grid opened. Instead:
 *
 * - design: main renders the saved version once in a hidden, offscreen, sandboxed window (the same
 *   `oide-artifact://` page and no-network CSP as the iframe; `Platform.snapshotPage`), keeps a small
 *   JPEG under `<userData>/artifact-thumbnails/` keyed by the artifact's version and update time, and
 *   hands the card a data: URL. One snapshot at a time, so a big grid never starts many renderers;
 *   a failed snapshot is not retried until the version changes (or oIDE restarts).
 * - doc: the first DOC_HEAD_BYTES of the Markdown (a card shows a few lines).
 * - board, whiteboard: the JSON, unless it is bigger than JSON_MAX_BYTES (the placeholder shows).
 */

/** What a card needs from a doc: enough Markdown to fill 120px, never the whole file. */
export const DOC_HEAD_BYTES = 6 * 1024;
/** Boards and whiteboards render from their JSON; above this (embedded images) the card keeps its placeholder. */
export const JSON_MAX_BYTES = 1024 * 1024;
/** Snapshots kept on disk; the oldest go first. */
export const MAX_CACHED = 500;

export type ThumbnailResult = CommandOutput<'artifacts.thumbnail'>;

export type SnapshotOutcome = { ok: true; jpeg: Buffer } | { ok: false; reason: 'failed' | 'timeout' };
/** Renders `url` in a hidden window and returns a JPEG of its first screen (electron-platform.ts). */
export type SnapshotPage = (url: string) => Promise<SnapshotOutcome>;

export interface ArtifactThumbnailsOptions {
  artifacts: ArtifactStore;
  /** Cache folder (`<userData>/artifact-thumbnails`). */
  dir: string;
  /** None (plain-Node tests, or no Electron): designs have no snapshot and keep their placeholder. */
  snapshot?: SnapshotPage;
  /** Telemetry: one per snapshot taken (never paths, titles or contents). */
  onSnapshot?: (e: { outcome: 'ok' | 'failed' | 'timeout'; durationMs: number; react: boolean }) => void;
  log?: { warn(msg: string, err?: unknown): void };
  now?: () => number;
}

export class ArtifactThumbnails {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly inflight = new Map<string, Promise<ThumbnailResult>>();
  /** Snapshot keys that failed this session: not retried until the artifact changes. */
  private readonly failed = new Set<string>();
  private ready: Promise<void> | undefined;

  constructor(private readonly o: ArtifactThumbnailsOptions) {}

  async get(id: string): Promise<ThumbnailResult> {
    const meta = this.o.artifacts.metaOf(id);
    if (meta.version === 0 || meta.retrieval?.status === 'retrieving') return { type: 'none' };
    if (meta.kind === 'design') return this.design(meta);
    const head = await this.o.artifacts.readHead(id, meta.kind === 'doc' ? DOC_HEAD_BYTES : JSON_MAX_BYTES).catch(() => null);
    if (!head) return { type: 'none' };
    // Half a JSON document does not parse: a board or whiteboard that big keeps its placeholder.
    if (head.truncated && meta.kind !== 'doc') return { type: 'none' };
    return { type: 'text', content: head.content, truncated: head.truncated, version: head.meta.version };
  }

  /** Drop every snapshot of an artifact (deleted). */
  async forget(id: string): Promise<void> {
    const prefix = `${idKey(id)}-`;
    const names = await readdir(this.o.dir).catch(() => [] as string[]);
    await Promise.all(names.filter((n) => n.startsWith(prefix)).map((n) => rm(join(this.o.dir, n), { force: true }).catch(() => undefined)));
  }

  private design(meta: ArtifactMeta): Promise<ThumbnailResult> {
    const key = `${idKey(meta.id)}-${meta.version}-${meta.updatedAt}`;
    const file = join(this.o.dir, `${key}.jpg`);
    const running = this.inflight.get(key);
    if (running) return running;
    const p = (async (): Promise<ThumbnailResult> => {
      const cached = await readFile(file).catch(() => null);
      if (cached?.length) return image(cached, meta.version);
      if (!this.o.snapshot || this.failed.has(key)) return { type: 'none' };
      const shot = await this.enqueue(() => this.take(meta));
      if (!shot) {
        this.failed.add(key);
        return { type: 'none' };
      }
      await this.store(meta.id, file, shot);
      return image(shot, meta.version);
    })().finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async take(meta: ArtifactMeta): Promise<Buffer | null> {
    // The artifact may have changed while this waited in the queue: the next call snapshots that.
    const now = this.o.artifacts.metaOf(meta.id);
    if (now.version !== meta.version || now.updatedAt !== meta.updatedAt) return null;
    const clock = this.o.now ?? Date.now;
    const t0 = clock();
    let r: SnapshotOutcome;
    try {
      r = await this.o.snapshot!(previewUrlOf(meta, { sourceMap: false }));
    } catch (err) {
      this.o.log?.warn('artifact snapshot failed', err);
      r = { ok: false, reason: 'failed' };
    }
    this.o.onSnapshot?.({ outcome: r.ok ? 'ok' : r.reason, durationMs: Math.max(0, Math.round(clock() - t0)), react: isReactDesign(meta) });
    return r.ok && r.jpeg.length ? r.jpeg : null;
  }

  /** One snapshot at a time (each is a whole renderer process). */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async store(id: string, file: string, jpeg: Buffer): Promise<void> {
    try {
      this.ready ??= mkdir(this.o.dir, { recursive: true }).then(() => undefined);
      await this.ready;
      // Older versions of this artifact are of no use any more.
      await this.forget(id);
      await writeFile(file, jpeg);
      await this.prune();
    } catch (err) {
      this.ready = undefined;
      this.o.log?.warn('could not cache an artifact snapshot', err);
    }
  }

  private async prune(): Promise<void> {
    const names = (await readdir(this.o.dir).catch(() => [] as string[])).filter((n) => n.endsWith('.jpg'));
    if (names.length <= MAX_CACHED) return;
    const aged = await Promise.all(names.map(async (n) => ({ n, t: (await stat(join(this.o.dir, n)).catch(() => null))?.mtimeMs ?? 0 })));
    aged.sort((a, b) => a.t - b.t);
    await Promise.all(aged.slice(0, names.length - MAX_CACHED).map(({ n }) => rm(join(this.o.dir, n), { force: true }).catch(() => undefined)));
  }
}

/** File-name-safe, fixed-length key of an artifact id. */
function idKey(id: string): string {
  return createHash('sha256').update(id).digest('hex').slice(0, 20);
}

function image(jpeg: Buffer, version: number): ThumbnailResult {
  return { type: 'image', url: `data:image/jpeg;base64,${jpeg.toString('base64')}`, version };
}
