import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, parse } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IpcError } from '../main/ipc/router.js';
import { WebDialogBroker } from './dialogs.js';

let root: string;
let folder: string;
let fileA: string;
let fileB: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'oide-dialogs-test-')));
  folder = join(root, 'proj');
  mkdirSync(folder);
  fileA = join(root, 'a.txt');
  fileB = join(root, 'b.txt');
  writeFileSync(fileA, 'a');
  writeFileSync(fileB, 'b');
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

type Call = [string, { id: string; kind?: string }];

function make(opts: { clients?: boolean; emitResult?: boolean; timeoutMs?: number; browseRoot?: string; startPath?: string } = {}) {
  const calls: Call[] = [];
  const emit = ((event: string, payload: { id: string }) => {
    calls.push([event, payload]);
    return opts.emitResult ?? true;
  }) as never;
  const broker = new WebDialogBroker({
    emit,
    hasClients: () => opts.clients ?? true,
    browseRoot: opts.browseRoot ?? root,
    ...(opts.startPath ? { startPath: opts.startPath } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
  });
  return { broker, calls };
}

/** The id of the latest `web.dialog` emitted. */
const idOf = (calls: Call[]) => calls.filter(([e]) => e === 'web.dialog').at(-1)![1].id;

async function rejection(p: Promise<unknown>): Promise<IpcError> {
  try {
    await p;
  } catch (err) {
    return err as IpcError;
  }
  throw new Error('expected a rejection');
}

describe('WebDialogBroker', () => {
  it('resolves cancel at once and emits nothing when no tab is connected', async () => {
    const { broker, calls } = make({ clients: false });
    expect(await broker.ask({ kind: 'pickFolder', title: 't' })).toEqual({ kind: 'cancel' });
    expect(await broker.pickFolder('t')).toBeNull();
    expect(await broker.pickFiles('pickFiles', 't')).toEqual([]);
    expect(await broker.confirm({ title: 't', message: 'm', confirmLabel: 'Go' })).toBe(false);
    expect(calls).toEqual([]);
    expect(broker.open()).toEqual([]);
  });

  it('emits web.dialog with an id and lists the dialog in open()', async () => {
    const { broker, calls } = make({ startPath: folder });
    const p = broker.ask({ kind: 'pickFolder', title: 'Pick' });
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toBe('web.dialog');
    const id = idOf(calls);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(calls[0]![1]).toMatchObject({ kind: 'pickFolder', title: 'Pick', startPath: folder });
    expect(broker.open()).toEqual([expect.objectContaining({ id, kind: 'pickFolder' })]);
    broker.cancelAll();
    await p;
  });

  it('uses a different id for every dialog', async () => {
    const { broker, calls } = make();
    const a = broker.ask({ kind: 'pickFolder', title: 'a' });
    const b = broker.ask({ kind: 'pickFolder', title: 'b' });
    const ids = calls.filter(([e]) => e === 'web.dialog').map(([, p]) => p.id);
    expect(new Set(ids).size).toBe(2);
    broker.cancelAll();
    await Promise.all([a, b]);
  });

  it('refuses an answer with an unknown id (not_found)', async () => {
    const { broker } = make();
    const err = await rejection(broker.answer('deadbeefdeadbeef', { kind: 'cancel' }));
    expect(err).toBeInstanceOf(IpcError);
    expect(err.code).toBe('not_found');
  });

  it('refuses paths for a confirmation and a confirmation for a picker (invalid_input)', async () => {
    const { broker, calls } = make();
    const c = broker.confirm({ title: 't', message: 'm', confirmLabel: 'Go' });
    const confirmId = idOf(calls);
    expect((await rejection(broker.answer(confirmId, { kind: 'paths', paths: [folder] }))).code).toBe('invalid_input');
    await broker.answer(confirmId, { kind: 'confirm', ok: true });
    expect(await c).toBe(true);

    const p = broker.pickFolder('t');
    expect((await rejection(broker.answer(idOf(calls), { kind: 'confirm', ok: true }))).code).toBe('invalid_input');
    broker.cancelAll();
    expect(await p).toBeNull();
  });

  it('answers a confirmation with ok:false', async () => {
    const { broker, calls } = make();
    const c = broker.confirm({ title: 't', message: 'm', confirmLabel: 'Go', danger: true });
    expect(calls[0]![1]).toMatchObject({ kind: 'confirm', danger: true, confirmLabel: 'Go' });
    await broker.answer(idOf(calls), { kind: 'confirm', ok: false });
    expect(await c).toBe(false);
  });

  it('resolves pickFolder with an existing folder inside the root', async () => {
    const { broker, calls } = make();
    const p = broker.pickFolder('t');
    await broker.answer(idOf(calls), { kind: 'paths', paths: [folder] });
    expect(await p).toBe(folder);
  });

  it('refuses a file for pickFolder and a folder for pickFile', async () => {
    const { broker, calls } = make();
    const p = broker.pickFolder('t');
    const id = idOf(calls);
    expect((await rejection(broker.answer(id, { kind: 'paths', paths: [fileA] }))).code).toBe('invalid_input');
    expect((await rejection(broker.answer(id, { kind: 'paths', paths: [join(root, 'missing')] }))).code).toBe('invalid_input');
    // The dialog stays open after a refused answer.
    expect(broker.open()).toHaveLength(1);
    broker.cancelAll();
    await p;

    const q = broker.pickFiles('pickFile', 't');
    expect((await rejection(broker.answer(idOf(calls), { kind: 'paths', paths: [folder] }))).code).toBe('invalid_input');
    broker.cancelAll();
    await q;
  });

  it('refuses two paths for a single-item picker', async () => {
    const { broker, calls } = make();
    const p = broker.pickFolder('t');
    expect((await rejection(broker.answer(idOf(calls), { kind: 'paths', paths: [folder, root] }))).code).toBe('invalid_input');
    broker.cancelAll();
    await p;
    const q = broker.pickFiles('pickFile', 't');
    expect((await rejection(broker.answer(idOf(calls), { kind: 'paths', paths: [fileA, fileB] }))).code).toBe('invalid_input');
    broker.cancelAll();
    await q;
  });

  it('refuses relative paths, NUL bytes and network shares (invalid_input)', async () => {
    const { broker, calls } = make();
    const p = broker.pickFolder('t');
    const id = idOf(calls);
    for (const bad of ['proj', './proj', '../proj', `${folder}\0x`, '//server/share', '\\\\server\\share']) {
      expect((await rejection(broker.answer(id, { kind: 'paths', paths: [bad] }))).code, bad).toBe('invalid_input');
    }
    broker.cancelAll();
    await p;
  });

  it('refuses a path outside the browse root (forbidden_path)', async () => {
    const { broker, calls } = make({ browseRoot: folder });
    const p = broker.pickFiles('pickFile', 't');
    const id = idOf(calls);
    expect((await rejection(broker.answer(id, { kind: 'paths', paths: [fileA] }))).code).toBe('forbidden_path');
    // A sibling whose name starts with the root's name is outside too.
    const sibling = join(root, 'proj-other');
    mkdirSync(sibling);
    writeFileSync(join(sibling, 'x.txt'), 'x');
    expect((await rejection(broker.answer(id, { kind: 'paths', paths: [join(sibling, 'x.txt')] }))).code).toBe('forbidden_path');
    // `..` segments are resolved before the check.
    expect((await rejection(broker.answer(id, { kind: 'paths', paths: [join(folder, '..', 'a.txt')] }))).code).toBe('forbidden_path');
    broker.cancelAll();
    await p;
  });

  it('accepts several existing files for pickFiles', async () => {
    const { broker, calls } = make();
    const p = broker.pickFiles('pickFiles', 'Files', [{ name: 'Text', extensions: ['txt'] }]);
    expect(calls[0]![1]).toMatchObject({ kind: 'pickFiles', filters: [{ name: 'Text', extensions: ['txt'] }] });
    await broker.answer(idOf(calls), { kind: 'paths', paths: [fileA, fileB] });
    expect(await p).toEqual([fileA, fileB]);
  });

  it('treats an empty path list as a cancellation', async () => {
    const { broker, calls } = make();
    const p = broker.pickFolder('t');
    await broker.answer(idOf(calls), { kind: 'paths', paths: [] });
    expect(await p).toBeNull();
  });

  it('emits web.dialogClosed after an answer and refuses a second answer (not_found)', async () => {
    const { broker, calls } = make();
    const p = broker.pickFolder('t');
    const id = idOf(calls);
    await broker.answer(id, { kind: 'paths', paths: [folder] });
    await p;
    expect(calls.at(-1)).toEqual(['web.dialogClosed', { id }]);
    expect(broker.open()).toEqual([]);
    expect((await rejection(broker.answer(id, { kind: 'paths', paths: [folder] }))).code).toBe('not_found');
    expect((await rejection(broker.answer(id, { kind: 'cancel' }))).code).toBe('not_found');
  });

  it('lets only the first of two concurrent answers win', async () => {
    const { broker, calls } = make();
    const p = broker.pickFolder('t');
    const id = idOf(calls);
    const results = await Promise.allSettled([
      broker.answer(id, { kind: 'paths', paths: [folder] }),
      broker.answer(id, { kind: 'paths', paths: [root] }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    // Whichever answer passes its checks first wins; the other is refused.
    expect([realpathSync.native(folder), realpathSync.native(root)]).toContain(await p);
    expect(calls.filter(([e]) => e === 'web.dialogClosed')).toHaveLength(1);
  });

  it('cancels a dialog nobody answers after timeoutMs', async () => {
    vi.useFakeTimers();
    const { broker, calls } = make({ timeoutMs: 50 });
    const p = broker.ask({ kind: 'confirm', title: 't', message: 'm', confirmLabel: 'Go' });
    const id = idOf(calls);
    await vi.advanceTimersByTimeAsync(49);
    expect(broker.open()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(await p).toEqual({ kind: 'cancel' });
    expect(broker.open()).toEqual([]);
    expect(calls.at(-1)).toEqual(['web.dialogClosed', { id }]);
  });

  it('cancelAll cancels every open dialog and emits dialogClosed for each', async () => {
    const { broker, calls } = make();
    const a = broker.ask({ kind: 'pickFolder', title: 'a' });
    const b = broker.confirm({ title: 'b', message: 'm', confirmLabel: 'Go' });
    broker.cancelAll();
    expect(await a).toEqual({ kind: 'cancel' });
    expect(await b).toBe(false);
    expect(broker.open()).toEqual([]);
    expect(calls.filter(([e]) => e === 'web.dialogClosed')).toHaveLength(2);
    broker.cancelAll();
  });

  it('cancels when emit reports nobody received the dialog', async () => {
    const { broker, calls } = make({ emitResult: false });
    expect(await broker.ask({ kind: 'pickFolder', title: 't' })).toEqual({ kind: 'cancel' });
    expect(broker.open()).toEqual([]);
    expect(calls.map(([e]) => e)).toEqual(['web.dialog', 'web.dialogClosed']);
  });

  it('with a filesystem-root browse root accepts any absolute path on that drive', async () => {
    const { broker, calls } = make({ browseRoot: parse(root).root });
    const p = broker.pickFolder('t');
    await broker.answer(idOf(calls), { kind: 'paths', paths: [folder] });
    expect(await p).toBe(folder);
  });
});
