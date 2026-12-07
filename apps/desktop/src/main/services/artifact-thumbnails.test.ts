import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { ArtifactStore, openStore } from '@oide/store';
import { ArtifactThumbnails, DOC_HEAD_BYTES, type SnapshotOutcome } from './artifact-thumbnails.js';

const made: string[] = [];
const temp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  made.push(d);
  return d;
};
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function setup(snapshot?: (url: string) => Promise<SnapshotOutcome>) {
  const s = openStore(':memory:');
  let t = 1_000;
  const artifacts = new ArtifactStore({ db: s.database, appDataDir: temp('oide-thumb-data-'), projectPath: (id) => s.projects.pathOf(id), now: () => (t += 1_000) });
  const dir = join(temp('oide-thumb-cache-'), 'artifact-thumbnails');
  const onSnapshot = vi.fn();
  const thumbs = new ArtifactThumbnails({ artifacts, dir, ...(snapshot ? { snapshot } : {}), onSnapshot });
  return { artifacts, thumbs, dir, onSnapshot };
}

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

describe('ArtifactThumbnails', () => {
  it('snapshots a design once per version and serves it from disk after that', async () => {
    const snapshot = vi.fn(async (): Promise<SnapshotOutcome> => ({ ok: true, jpeg: JPEG }));
    const { artifacts, thumbs, dir, onSnapshot } = setup(snapshot);
    const a = await artifacts.create({ title: 'Landing', kind: 'design', content: '<p>v1</p>' });

    const first = await thumbs.get(a.id);
    expect(first).toEqual({ type: 'image', url: `data:image/jpeg;base64,${JPEG.toString('base64')}`, version: 1 });
    // A picture, not something to edit: served without the source map (ADR 0046).
    expect(snapshot).toHaveBeenCalledWith(`oide-artifact://${a.id}/index.html?oide-map=off`);
    expect(onSnapshot).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'ok', react: false }));
    expect(await thumbs.get(a.id)).toEqual(first);
    // A fresh service (oIDE restarted) reads the same file.
    const again = new ArtifactThumbnails({ artifacts, dir, snapshot });
    expect(await again.get(a.id)).toEqual(first);
    expect(snapshot).toHaveBeenCalledTimes(1);

    // A new version gets a new snapshot, and the old file goes.
    await artifacts.save(a.id, '<p>v2</p>');
    expect(await thumbs.get(a.id)).toMatchObject({ type: 'image', version: 2 });
    expect(snapshot).toHaveBeenCalledTimes(2);
    expect(readdirSync(dir)).toHaveLength(1);

    await thumbs.forget(a.id);
    expect(readdirSync(dir)).toHaveLength(0);
  });

  it('takes one snapshot at a time and shares one between cards asking together', async () => {
    let running = 0;
    let most = 0;
    const snapshot = vi.fn(async (): Promise<SnapshotOutcome> => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return { ok: true, jpeg: JPEG };
    });
    const { artifacts, thumbs } = setup(snapshot);
    const ids = [];
    for (let i = 0; i < 4; i++) ids.push((await artifacts.create({ title: `D${i}`, kind: 'design', content: `<p>${i}</p>` })).id);
    const out = await Promise.all([...ids, ...ids].map((id) => thumbs.get(id)));
    expect(out.every((r) => r.type === 'image')).toBe(true);
    expect(snapshot).toHaveBeenCalledTimes(4);
    expect(most).toBe(1);
  });

  it('does not retry a failed snapshot for the same version', async () => {
    const snapshot = vi.fn(async (): Promise<SnapshotOutcome> => ({ ok: false, reason: 'timeout' }));
    const { artifacts, thumbs, dir, onSnapshot } = setup(snapshot);
    const a = await artifacts.create({ title: 'Slow', kind: 'design', content: '<p>x</p>' });
    expect(await thumbs.get(a.id)).toEqual({ type: 'none' });
    expect(await thumbs.get(a.id)).toEqual({ type: 'none' });
    expect(snapshot).toHaveBeenCalledTimes(1);
    expect(onSnapshot).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'timeout' }));
    expect(existsSync(dir) ? readdirSync(dir) : []).toHaveLength(0);
  });

  it('has no design snapshot without a snapshot function (plain Node)', async () => {
    const { artifacts, thumbs } = setup();
    const a = await artifacts.create({ title: 'D', kind: 'design', content: '<p>x</p>' });
    expect(await thumbs.get(a.id)).toEqual({ type: 'none' });
  });

  it('sends only the start of a big doc, and a whiteboard whole', async () => {
    const { artifacts, thumbs } = setup();
    const big = Array.from({ length: 4000 }, (_, i) => `Paragraph ${i}.`).join('\n\n');
    const doc = await artifacts.create({ title: 'Big doc', kind: 'doc', content: big });
    const r = await thumbs.get(doc.id);
    expect(r).toMatchObject({ type: 'text', truncated: true, version: 1 });
    expect(r.type === 'text' && Buffer.byteLength(r.content)).toBeLessThanOrEqual(DOC_HEAD_BYTES);
    expect(r.type === 'text' && r.content).toContain('Paragraph 0.');

    const wb = '{"type":"excalidraw","elements":[]}';
    const w = await artifacts.create({ title: 'Flow', kind: 'whiteboard', content: wb });
    expect(await thumbs.get(w.id)).toMatchObject({ type: 'text', truncated: false });
  });

  it('has nothing for an artifact still waiting for its files', async () => {
    const { artifacts, thumbs } = setup(async () => ({ ok: true, jpeg: JPEG }));
    const a = await artifacts.createLinked({ url: 'https://claude.ai/public/artifacts/0b6f1f7e-6f7a-4d55-9a49-8d2f8f2b2c11', kind: 'design' });
    expect(await thumbs.get(a.id)).toEqual({ type: 'none' });
  });
});
