import { describe, expect, it } from 'vitest';
import { LINE_CHANGES_KEEP, LINE_CHANGE_STAGE, LineChange } from '@oide/protocol';
import { openStore } from '@oide/store';
import { LINE_CHANGES_KEY, LineChanges, lineChangesBetween } from './line-changes.js';

/** A store, a clock and a save that records around it, as the `settings.update` handler does. */
function setup() {
  const store = openStore(':memory:');
  let t = 1_800_000_000_000;
  const changes = new LineChanges(store.ui.kv, () => t);
  const save = (patch: Record<string, unknown>) => {
    const before = store.settings.get();
    store.settings.update(patch);
    t += 1_000;
    return changes.record(before, store.settings.get());
  };
  return { store, changes, save, at: () => t };
}

describe('line changes', () => {
  it('records maxRounds 3 → 2 as one change with both values', () => {
    const { changes, save, at } = setup();
    const added = save({ agents: { verification: { maxRounds: 2 } } });
    expect(added).toEqual([{ at: at(), setting: 'max_rounds', from: 3, to: 2 }]);
    expect(changes.list()).toEqual(added);
  });

  it('records nothing for a save that changes nothing on the line', () => {
    const { changes, save } = setup();
    expect(save({ agents: { verification: { maxRounds: 3 } } })).toEqual([]);
    expect(save({})).toEqual([]);
    expect(changes.list()).toEqual([]);
  });

  it('records nothing for a change of ui.accent', () => {
    const { changes, save, store } = setup();
    expect(save({ ui: { accent: '#7FC8A9' } })).toEqual([]);
    expect(changes.list()).toEqual([]);
    expect(store.ui.kv.get(LINE_CHANGES_KEY)).toBeUndefined();
  });

  it('keeps only the newest 200', () => {
    const { changes, save } = setup();
    for (let i = 0; i < LINE_CHANGES_KEEP + 5; i++) save({ agents: { maxRunning: i % 2 ? 5 : 4 } });
    const list = changes.list();
    expect(list).toHaveLength(LINE_CHANGES_KEEP);
    // Newest first, and the oldest five are gone.
    expect(list[0]!.at).toBeGreaterThan(list[1]!.at);
    expect(list.at(-1)!.at).toBe(list[0]!.at - (LINE_CHANGES_KEEP - 1) * 1_000);
  });

  it('records a project’s landing with its project, typed values only, and lists it for that project', () => {
    const { changes, save } = setup();
    save({ agents: { landing: { mode: { p1: 'merge_main' } }, autopilot: { startsPerDay: 10 } } });
    const list = changes.list('p1');
    expect(list.map((c) => [c.setting, c.from, c.to, c.projectId])).toEqual([
      ['starts_per_day', 20, 10, undefined],
      ['landing_mode', 'manual', 'merge_main', 'p1'],
    ]);
    expect(changes.list('p2').map((c) => c.setting)).toEqual(['starts_per_day']);
    for (const c of list) expect(LineChange.parse(c)).toEqual(c);
  });

  it("records the builders' model per project as an enum value, never a model or an own preset's name", () => {
    const { changes, save } = setup();
    const models = (m: Record<string, unknown>) => save({ agents: { autopilot: { models: { p1: m } } } });
    models({ presetId: 'cheap' });
    models({ presetId: null, model: { model: 'claude-secret-1', effort: 'high' } });
    models({ model: null });
    models({ presetId: 'my-secret-preset' });
    expect(changes.list('p1').map((c) => [c.setting, c.from, c.to, c.projectId])).toEqual([
      ['builder_models', 'project_default', 'own', 'p1'],
      ['builder_models', 'own', 'project_default', 'p1'],
      ['builder_models', 'cheap', 'own', 'p1'],
      ['builder_models', 'project_default', 'cheap', 'p1'],
    ]);
    expect(changes.list('p2')).toEqual([]);
    expect(LINE_CHANGE_STAGE.builder_models).toBe('build');
    expect(JSON.stringify(changes.list())).not.toContain('secret');
  });

  it("records the builders' extensions per project as all or how many, never an id", () => {
    const { changes, save } = setup();
    const extensions = (ids: string[] | null) => save({ agents: { autopilot: { extensions: { p1: ids } } } });
    extensions(['secret-one', 'secret-two']);
    extensions(['secret-two']);
    extensions([]);
    extensions(null);
    expect(changes.list('p1').map((c) => [c.setting, c.from, c.to, c.projectId])).toEqual([
      ['builder_extensions', 0, 'all', 'p1'],
      ['builder_extensions', 1, 0, 'p1'],
      ['builder_extensions', 2, 1, 'p1'],
      ['builder_extensions', 'all', 2, 'p1'],
    ]);
    expect(changes.list('p2')).toEqual([]);
    expect(LINE_CHANGE_STAGE.builder_extensions).toBe('build');
    expect(JSON.stringify(changes.list())).not.toContain('secret');
  });

  it('counts techniques on by default and paths that need a person, never their text', () => {
    const { store } = setup();
    const before = store.settings.get();
    const after = structuredClone(before);
    after.permissions.humanPaths = [...after.permissions.humanPaths, 'secrets/**'];
    after.techniques = after.techniques.map((t, i) => (i === 0 ? { ...t, enabledByDefault: !t.enabledByDefault } : t));
    const out = lineChangesBetween(before, after, 5);
    expect(out.find((c) => c.setting === 'human_paths')).toEqual({ at: 5, setting: 'human_paths', from: 0, to: 1 });
    expect(out.find((c) => c.setting === 'technique_default')).toMatchObject({ setting: 'technique_default' });
    expect(JSON.stringify(out)).not.toContain('secrets');
  });

  it('skips a stored entry this build cannot read', () => {
    const { store, changes, save } = setup();
    store.ui.kv.set(LINE_CHANGES_KEY, [{ at: 1, setting: 'paths', from: 'C:/x', to: 'C:/y' }]);
    save({ agents: { verification: { reviewer: true } } });
    expect(changes.list().map((c) => c.setting)).toEqual(['reviewer']);
  });
});
