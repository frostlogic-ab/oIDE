import { afterAll, describe, expect, it } from 'vitest';
import { ARTIFACT_PIN_LIMITS, type ArtifactPin } from '@oide/protocol';
import { ArtifactStore, artifactPinsKey, openStore } from '../src/index.js';
import { cleanup, tempDir } from './helpers.js';

afterAll(cleanup);

const pin = (n: number, extra: Partial<ArtifactPin> = {}): ArtifactPin => ({ id: `p${n}`, n, text: 'Pricing that scales', comment: `Comment ${n}`, checked: true, ...extra });

function setup() {
  const s = openStore(':memory:');
  const store = new ArtifactStore({ db: s.database, appDataDir: tempDir('oide-appdata-'), projectPath: (id) => s.projects.pathOf(id) });
  return { s, store, pins: s.artifactPins };
}

describe('artifact comment pins (ui_state artifact-pins:<id>)', () => {
  it('keeps the pins with their sent and resolved marks', () => {
    const { s, pins } = setup();
    pins.set('a1', [pin(1), pin(2, { checked: false, sent: { version: 5, agentId: 'ag-1', at: 1_000 } }), pin(3, { resolved: true, sent: { version: 4, agentId: 'ag-1', at: 900 } })]);
    expect(s.ui.kv.keys()).toContain('artifact-pins:a1');
    expect(pins.get('a1').map((p) => [p.n, p.sent?.version, p.resolved])).toEqual([
      [1, undefined, undefined],
      [2, 5, undefined],
      [3, 4, true],
    ]);
    // No pins left: the key goes.
    pins.set('a1', []);
    expect(s.ui.kv.keys()).not.toContain('artifact-pins:a1');
    expect(pins.get('a1')).toEqual([]);
  });

  it('refuses more than 100 pins or a comment past its limit, and ignores stored rows that no longer parse', () => {
    const { s, pins } = setup();
    expect(() => pins.set('a1', Array.from({ length: ARTIFACT_PIN_LIMITS.pins + 1 }, (_, i) => pin(i + 1)))).toThrow();
    expect(() => pins.set('a1', [pin(1, { comment: 'x'.repeat(ARTIFACT_PIN_LIMITS.comment + 1) })])).toThrow();
    expect(s.ui.kv.keys()).not.toContain('artifact-pins:a1');
    s.ui.kv.set(artifactPinsKey('a1'), [{ id: 'p1', n: 'one' }]);
    expect(pins.get('a1')).toEqual([]);
  });

  it('deleting the artifact deletes its pins', async () => {
    const { s, store, pins } = setup();
    const meta = await store.create({ title: 'Pricing page', kind: 'design' });
    const other = await store.create({ title: 'Retry design', kind: 'doc' });
    pins.set(meta.id, [pin(1)]);
    pins.set(other.id, [pin(1)]);
    expect(await store.delete(meta.id)).toBe(true);
    expect(s.ui.kv.keys()).not.toContain(artifactPinsKey(meta.id));
    expect(pins.get(other.id)).toHaveLength(1);
  });
});
