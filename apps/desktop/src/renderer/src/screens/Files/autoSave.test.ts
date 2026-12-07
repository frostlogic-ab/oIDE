import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Settings, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useSettings } from '../../stores/settings';
import { useUi } from '../../stores/ui';
import { AUTO_SAVE_DELAY_MS, createSaver, isDirty, type SaveState } from './autoSave';
import { useFiles } from './filesStore';

/** A stand-in for a Monaco model: each edit is a new version. */
class FakeModel {
  version = 1;
  disposed = false;
  constructor(public text: string) {}
  type(more: string): void {
    this.text += more;
    this.version++;
  }
  getAlternativeVersionId = () => this.version;
  getValue = () => this.text;
  isDisposed = () => this.disposed;
}

const ROOT = '/code/app';
const ID = `${ROOT}::src/a.ts`;
let disk: Map<string, string>;
let failWrite: Error | null;
/** Resolves a held write (`holdWrites`). */
let holdWrites = false;
const held: Array<() => void> = [];
const invoke = vi.fn(async (command: string, input: unknown): Promise<unknown> => {
  const { path, content } = input as { root: string; path: string; content?: string };
  if (command === 'files.read') {
    if (!disk.has(path)) throw new Error('[not_found] Not a file');
    return { content: disk.get(path), binary: false };
  }
  if (command === 'files.write') {
    if (holdWrites) await new Promise<void>((r) => held.push(r));
    if (failWrite) throw failWrite;
    disk.set(path, content!);
    return { ok: true };
  }
  throw new Error(`[not_implemented] ${command}`);
});
const writes = () => invoke.mock.calls.filter(([c]) => c === 'files.write').map(([, i]) => i as { path: string; content: string });

function setup(text = 'one') {
  const entries = new Map<string, SaveState & { model: FakeModel }>();
  const model = new FakeModel(text);
  const e: SaveState & { model: FakeModel } = { model, saved: model.version, base: text, readOnly: false };
  entries.set(ID, e);
  disk.set('src/a.ts', text);
  useFiles.setState({ dirty: {}, tabs: [{ id: ID, projectId: 'p', root: ROOT, path: 'src/a.ts' }] });
  return { entries, model, e, saver: createSaver(entries) };
}

beforeEach(() => {
  vi.useFakeTimers();
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
  invoke.mockClear();
  disk = new Map();
  failWrite = null;
  holdWrites = false;
  held.length = 0;
  useUi.setState({ toasts: [] });
  useSettings.setState({ settings: Settings.parse({ claude: {}, models: {}, agents: { notifications: {} }, techniques: [], permissions: {}, ui: {} }) });
});
afterEach(() => vi.useRealTimers());

const toasts = () => useUi.getState().toasts.map((t) => t.message);

describe('auto save', () => {
  it('writes an edited file once, a moment after the last edit, with no toast', async () => {
    const { model, e, saver } = setup();
    useFiles.getState().setDirty(ID, true);
    model.type(' two');
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS - 100);
    model.type(' three');
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS - 100);
    expect(writes()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(writes()).toEqual([{ root: ROOT, path: 'src/a.ts', content: 'one two three' }]);
    expect(isDirty(e)).toBe(false);
    expect(useFiles.getState().dirty).toEqual({});
    expect(toasts()).toEqual([]);
  });

  it('does nothing with the setting off, or for a read-only file', async () => {
    const { model, e, saver } = setup();
    const s = useSettings.getState().settings!;
    useSettings.setState({ settings: { ...s, editor: { ...s.editor, autoSave: false } } });
    model.type('!');
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS * 3);
    await saver.flush([ID]);
    expect(writes()).toEqual([]);

    useSettings.setState({ settings: s });
    e.readOnly = true;
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS * 3);
    expect(writes()).toEqual([]);
  });

  it('never overwrites a file changed on disk since it was read: it stops, says so once, and Save still writes', async () => {
    const { model, e, saver } = setup();
    disk.set('src/a.ts', 'changed by an agent');
    model.type('!');
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS);
    expect(writes()).toEqual([]);
    expect(e.autoSaveFailed).toBe(true);
    expect(toasts()).toEqual(['src/a.ts changed on disk since you opened it, so auto save stopped for it. Save writes your version.']);

    model.type('?');
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS);
    expect(writes()).toEqual([]);
    expect(toasts()).toHaveLength(1);

    // Ctrl/Cmd+S or Save: the user's version wins, and auto save works again.
    expect(await saver.write(e, false)).toBe(true);
    expect(disk.get('src/a.ts')).toBe('one!?');
    expect(e.autoSaveFailed).toBe(false);
    model.type('.');
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS);
    expect(disk.get('src/a.ts')).toBe('one!?.');
  });

  it('does not recreate a file deleted or moved away under the tab', async () => {
    const { model, e, saver } = setup();
    disk.delete('src/a.ts');
    model.type('!');
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS);
    expect(writes()).toEqual([]);
    expect(e.autoSaveFailed).toBe(true);
    expect(toasts()).toEqual(['src/a.ts is no longer on disk (renamed, moved or deleted), so auto save stopped for it. Save writes your version.']);
  });

  it('writes to the new path after a rename re-keys the tab', async () => {
    const { entries, model, e, saver } = setup();
    entries.delete(ID);
    entries.set(`${ROOT}::src/b.ts`, e);
    disk.set('src/b.ts', disk.get('src/a.ts')!);
    disk.delete('src/a.ts');
    model.type('!');
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS);
    expect(writes()).toEqual([{ root: ROOT, path: 'src/b.ts', content: 'one!' }]);
    expect(disk.has('src/a.ts')).toBe(false);
  });

  it('a failed write toasts once until a write works again (no retry loop)', async () => {
    const { model, e, saver } = setup();
    failWrite = new Error('disk full');
    model.type('!');
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS * 5);
    expect(writes()).toHaveLength(1);
    model.type('?');
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS);
    expect(writes()).toHaveLength(2);
    expect(toasts()).toEqual(["Couldn't save src/a.ts: disk full"]);
    expect(e.autoSaveFailed).toBe(true);
    failWrite = null;
    model.type('.');
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS);
    expect(e.autoSaveFailed).toBe(false);
    expect(disk.get('src/a.ts')).toBe('one!?.');
  });

  it('flushes a closing tab at once, and writes of one file land in order', async () => {
    const { model, e, saver } = setup();
    holdWrites = true;
    model.type(' two');
    const first = saver.write(e, false);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    // Typed while the first write is in flight; then the tab closes.
    model.type(' three');
    saver.schedule(e);
    const flushed = saver.flush([ID]);
    expect(e.timer).toBeUndefined();
    expect(e.pending).toBe(2);
    held.shift()!();
    await first;
    await vi.waitFor(() => expect(held).toHaveLength(1));
    held.shift()!();
    await flushed;
    expect(writes().map((w) => w.content)).toEqual(['one two', 'one two three']);
    expect(disk.get('src/a.ts')).toBe('one two three');
    expect(isDirty(e)).toBe(false);
    expect(e.pending).toBe(0);
  });

  it('a write that ends after Discard reloaded the model keeps the reloaded state (no stuck dot)', async () => {
    const { model, e, saver } = setup();
    holdWrites = true;
    model.type('!');
    const w = saver.write(e, false);
    await vi.waitFor(() => expect(held).toHaveLength(1));
    // Discard changes: the model takes the file on disk.
    model.text = 'one';
    model.version++;
    e.saved = model.version;
    e.base = 'one';
    held.shift()!();
    await w;
    expect(isDirty(e)).toBe(false);
    expect(e.base).toBe('one');
  });

  it('holds auto saves under a path while a rename, move, delete or discard runs, then resumes them', async () => {
    const { model, e, saver } = setup();
    model.type('!');
    saver.schedule(e);
    const release = await saver.hold(ROOT, ['src']);
    expect(e.timer).toBeUndefined();
    model.type('?');
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS * 3);
    await saver.flush([ID]);
    expect(writes()).toEqual([]);
    // Another folder or checkout is not held.
    expect(await saver.hold(ROOT, ['srcx'])).toBeTypeOf('function');
    expect(await saver.hold('/code/other', ['src'])).toBeTypeOf('function');
    // A second operation on the file (a folder delete during a rename) keeps it held until both end.
    const second = await saver.hold(ROOT, ['src/a.ts']);
    release();
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS * 3);
    expect(await saver.write(e, false)).toBe(false);
    expect(writes()).toEqual([]);
    second();
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS);
    expect(writes()).toEqual([{ root: ROOT, path: 'src/a.ts', content: 'one!?' }]);
  });

  it('skips an auto save while Discard changes reads the file again', async () => {
    const { model, e, saver } = setup();
    model.type('!');
    e.reloading = true;
    saver.schedule(e);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS);
    await saver.flush([ID]);
    expect(writes()).toEqual([]);
  });
});

describe('Save in the unsaved changes dialog', () => {
  it('writes the listed tabs now and reports a failed write with why, without a toast', async () => {
    const { model, e, saver } = setup();
    model.type('!');
    useFiles.getState().setDirty(ID, true);
    saver.schedule(e);
    expect(await saver.save([ID, `${ROOT}::not-open.ts`])).toEqual(new Map());
    expect(writes()).toEqual([{ root: ROOT, path: 'src/a.ts', content: 'one!' }]);
    expect(useFiles.getState().dirty).toEqual({});
    // The pending auto save was folded into this write.
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_DELAY_MS);
    expect(writes()).toHaveLength(1);

    model.type('?');
    useFiles.getState().setDirty(ID, true);
    failWrite = new Error('[io] disk full');
    const failed = await saver.save([ID]);
    expect([...failed.keys()]).toEqual([ID]);
    expect(failed.get(ID)).toMatch(/disk full/);
    expect(toasts()).toEqual([]);
    expect(useFiles.getState().dirty).toEqual({ [ID]: true });

    e.readOnly = true;
    expect((await saver.save([ID])).get(ID)).toBe('the file is read-only');
  });
});
