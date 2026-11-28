import { afterAll, describe, expect, it } from 'vitest';
import { ArtifactStore, openStore } from '../src/index.js';
import { cleanup, tempDir } from './helpers.js';

afterAll(cleanup);

function setup() {
  const s = openStore(':memory:');
  return new ArtifactStore({ db: s.database, appDataDir: tempDir('oide-appdata-'), projectPath: (id) => s.projects.pathOf(id) });
}

describe('ArtifactStore.readHead (grid thumbnails)', () => {
  it('returns a small entry file whole', async () => {
    const store = setup();
    const a = await store.create({ title: 'Notes', kind: 'doc', content: '# Notes\n\nShort.' });
    const head = await store.readHead(a.id, 4096);
    const whole = (await store.read(a.id)).content;
    expect(whole).toContain('Short.');
    expect(head).toMatchObject({ content: whole, truncated: false, size: Buffer.byteLength(whole) });
    expect(head.meta.id).toBe(a.id);
  });

  it('reads only the start of a big file, cut at the last whole line', async () => {
    const store = setup();
    const body = Array.from({ length: 5000 }, (_, i) => `Line ${i} with some words: é ü 🙂`).join('\n');
    const a = await store.create({ title: 'Big', kind: 'doc', content: body });
    const head = await store.readHead(a.id, 1000);
    expect(head.truncated).toBe(true);
    const whole = (await store.read(a.id)).content;
    expect(head.size).toBe(Buffer.byteLength(whole));
    expect(Buffer.byteLength(head.content)).toBeLessThanOrEqual(1000);
    expect(whole.startsWith(head.content)).toBe(true);
    expect(head.content.endsWith('🙂')).toBe(true);
  });

  it('has no content at version 0', async () => {
    const store = setup();
    const a = await store.createLinked({ url: 'https://claude.ai/public/artifacts/0b6f1f7e-6f7a-4d55-9a49-8d2f8f2b2c11', kind: 'doc' });
    expect(await store.readHead(a.id, 100)).toMatchObject({ content: '', truncated: false, size: 0 });
  });
});
