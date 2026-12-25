import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ProjectInfo } from '@oide/extension-api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REBUILD, repoIdFor, SYNC } from '../dist/projects.js';
import { matters, MAX_WAIT_MS, QUIET_MS, RETRY_MS } from '../dist/sync.js';
import { LOCAL, Projects } from './projects-stand-in.test.helper.js';

// The stand-in CLI is a real process, so its time is real; only oIDE's own clock is moved by hand.
const realTimeout = globalThis.setTimeout;
const pause = (ms: number) => new Promise((r) => realTimeout(r, ms));
async function until(check: () => void): Promise<void> {
  for (let left = 600; ; left--) {
    try {
      return check();
    } catch (err) {
      if (!left) throw err;
      await pause(20);
    }
  }
}

const TIMEOUT = 60_000;
const MINUTE = 60_000;
const NONE = { kind: 'none' } as const;

let pc: Projects;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  pc = new Projects();
});
afterEach(() => {
  pc.dispose();
  vi.useRealTimers();
});

const db = (p: ProjectInfo) => path.join(p.path, '.spannercg', 'spannercg.db');
const syncs = () => pc.runs().filter((r) => r.args === 'sync');
const code = (p: ProjectInfo, text: string) => writeFileSync(path.join(p.path, 'code.ts'), text);

/** A project that has an index already, not made by oIDE. */
function indexed(name = 'shop', over: Partial<ProjectInfo> = {}): ProjectInfo {
  const p = pc.project(name, over);
  mkdirSync(path.dirname(db(p)));
  writeFileSync(db(p), 'old');
  code(p, 'oldName');
  return p;
}

type Started = ReturnType<Projects['start']>;
const start = (list: ProjectInfo[], opts: Parameters<Projects['start']>[1] = {}) => pc.start(list, { autoSync: true, ...opts });
const change = (o: Started, p: ProjectInfo, paths: string[] | null = ['code.ts']) => o.projects.filesChanged({ projectId: p.id, paths });

/** `n` syncs have ended, and nothing else starts. */
async function synced(o: Started, n: number): Promise<void> {
  await until(() => expect(syncs()).toHaveLength(n));
  await until(() => expect([...o.projectStatus.values()].map((s) => s.text)).not.toContain('Syncing…'));
  // A retry after a failure does not say "Syncing…"; the menu's state tells that it runs.
  await until(() => expect([...o.projectState.values()]).not.toContain('busy'));
  await settled(o, n);
}
/** Still only `n` syncs, once anything that was due has had the time to start. */
async function settled(o: Started, n: number): Promise<void> {
  await o.projects.refresh();
  await pause(250);
  await o.projects.refresh();
  expect(syncs()).toHaveLength(n);
}
/** The project is there, the database is ready, and the sync after a start is done. */
async function running(p: ProjectInfo, database: typeof NONE | typeof LOCAL = NONE, opts: Parameters<Projects['start']>[1] = {}): Promise<Started> {
  const o = start([p], opts);
  await o.projects.ready({ program: pc.program, database });
  await synced(o, 1);
  return o;
}

describe('spannercg sync: when', () => {
  it('a retry that the person cancels stops the retries, and the next change syncs again', { timeout: TIMEOUT }, async () => {
    const p = indexed();
    pc.mode('sync-fail');
    const o = await running(p);
    expect(o.status(p)?.detail).toContain('oIDE tries again after 1 minute');
    pc.mode('sync-hold');
    vi.advanceTimersByTime(RETRY_MS[0]!);
    await until(() => expect(syncs()).toHaveLength(2));
    expect(await o.projects.cancel(p.id)).toBe(true);
    await until(() => expect(o.projectState.get(p.id)).toBe('ready'));
    await until(() => expect(o.status(p)?.detail).toContain('You cancelled the last try; oIDE syncs again after the next change.'));
    expect(o.status(p)?.detail).not.toContain('tries again');
    vi.advanceTimersByTime(RETRY_MS[2]!);
    await settled(o, 2);

    pc.mode('ok');
    code(p, 'newName');
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS - 1);
    await settled(o, 2);
    vi.advanceTimersByTime(1);
    await synced(o, 3);
    expect(o.status(p)).toMatchObject({ state: 'ok', text: expect.stringMatching(/^Up to date/) });
  });

  it('after a rebuild that failed, the status follows the syncs and keeps the last error', { timeout: TIMEOUT }, async () => {
    const p = indexed();
    const o = await running(p);
    const rebuild = async () => {
      const plan = await o.projects.plan(p);
      if ('problem' in plan) throw new Error(plan.problem);
      pc.mode('fail');
      expect(await o.projects.start(p.id, 'rebuild', plan)).toBe(true);
      await until(() => expect(o.status(p)).toMatchObject({ state: 'error', text: 'Rebuilding the index failed', detail: expect.stringContaining('boom') }));
      await until(() => expect(o.projectState.get(p.id)).toBe('ready'));
    };
    await rebuild();
    // Not at once, or nobody would see the error.
    await settled(o, 1);
    pc.mode('ok');
    vi.advanceTimersByTime(QUIET_MS);
    await synced(o, 2);
    expect(o.status(p)).toMatchObject({ state: 'ok', text: expect.stringMatching(/^Up to date, last sync/), detail: expect.stringMatching(/Last error, .*: Rebuilding the index failed\. .*boom/) });

    await rebuild();
    pc.mode('sync-fail');
    vi.advanceTimersByTime(QUIET_MS);
    await synced(o, 3);
    expect(o.status(p)).toMatchObject({ state: 'error', text: expect.stringMatching(/^Out of date since/), detail: expect.stringMatching(/database is locked[^]*Last error, .*boom/) });
  });

  it('a burst of changes gives one sync, 30 seconds after the last one', { timeout: TIMEOUT }, async () => {
    const p = indexed();
    const o = await running(p);
    code(p, 'newName');
    for (let i = 0; i < 10; i++) {
      change(o, p);
      vi.advanceTimersByTime(QUIET_MS - 1);
    }
    await settled(o, 1);
    vi.advanceTimersByTime(1);
    await synced(o, 2);
    expect(readFileSync(db(p), 'utf8')).toBe('newName');
    expect(syncs()[1]).toMatchObject({ cwd: p.path, overlap: false });
    vi.advanceTimersByTime(60 * MINUTE);
    await settled(o, 2);
  });

  it('syncs within 5 minutes while changes keep coming', { timeout: TIMEOUT }, async () => {
    const p = indexed();
    const o = await running(p);
    const step = 10_000;
    for (let t = 0; t < MAX_WAIT_MS - step; t += step) {
      change(o, p);
      vi.advanceTimersByTime(step);
    }
    await settled(o, 1);
    change(o, p);
    vi.advanceTimersByTime(step);
    await synced(o, 2);
  });

  it('changes during a sync give exactly one more', { timeout: TIMEOUT }, async () => {
    const p = indexed();
    const o = await running(p);
    pc.mode('sync-hold');
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    await until(() => expect(syncs()).toHaveLength(2));
    code(p, 'during');
    for (let i = 0; i < 5; i++) {
      change(o, p);
      vi.advanceTimersByTime(QUIET_MS); // due, and due again, while the sync still runs
    }
    await settled(o, 2);
    pc.release();
    await synced(o, 3);
    expect(readFileSync(db(p), 'utf8')).toBe('during');
    expect(syncs().some((r) => r.overlap)).toBe(false);
    vi.advanceTimersByTime(60 * MINUTE);
    await settled(o, 3);
  });

  it('what a sync writes itself does not start another one', { timeout: TIMEOUT }, async () => {
    const p = indexed();
    const o = await running(p);
    code(p, 'newName');
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    await synced(o, 2);
    expect(readFileSync(db(p), 'utf8')).toBe('newName'); // it did write
    change(o, p, ['.spannercg', '.spannercg/spannercg.db', '.spannercg/spannercg.db-wal']);
    change(o, p, ['spannercg.json']);
    vi.advanceTimersByTime(60 * MINUTE);
    await settled(o, 2);
    // Together with a change of the code it counts, and so does "too many to list".
    expect([['.spannercg/spannercg.db', 'src/a.ts'], null, ['src/.spannercg.ts'], ['pkg/.spannercg/spannercg.db'], []].map(matters)).toEqual([true, true, true, false, false]);
  });

  it('with spannercg.autoSync off, neither a start nor file changes start anything', { timeout: TIMEOUT }, async () => {
    const p = indexed();
    const o = start([p], { autoSync: false });
    await o.projects.ready({ program: pc.program, database: NONE });
    for (let i = 0; i < 20; i++) {
      change(o, p);
      vi.advanceTimersByTime(MINUTE);
    }
    await settled(o, 0);
    expect(o.status(p)).toMatchObject({ state: 'ok', text: expect.stringMatching(/^Indexed/), detail: expect.stringContaining('Automatic sync is off') });

    // On again: the next change brings in everything.
    o.settings.set('spannercg.autoSync', true);
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    await synced(o, 1);
  });

  it('syncs a change that was made while oIDE was closed, after the next start', { timeout: TIMEOUT }, async () => {
    const p = pc.project('closed');
    code(p, 'oldName');
    const first = start([p]);
    await first.projects.ready({ program: pc.program, database: NONE });
    await until(() => expect(first.status(p)?.text).toMatch(/^Indexed/));
    // Just indexed, so there is nothing to sync.
    await settled(first, 0);
    first.projects.dispose();

    code(p, 'newName');
    vi.advanceTimersByTime(24 * 60 * MINUTE);
    const next = await running(p);
    expect(readFileSync(db(p), 'utf8')).toBe('newName');
    expect(next.status(p)).toMatchObject({ state: 'ok', text: expect.stringMatching(/^Up to date, last sync .*\d/) });
  });

  it('syncs only trusted projects that it has, and stops when one is removed', { timeout: TIMEOUT }, async () => {
    const [p, stranger] = [indexed(), indexed('stranger', { trusted: false })];
    const o = start([p, stranger]);
    await o.projects.ready({ program: pc.program, database: NONE });
    await synced(o, 1);
    change(o, stranger);
    o.projects.filesChanged({ projectId: 'unknown', paths: null });
    change(o, p);
    await o.change([stranger]);
    vi.advanceTimersByTime(60 * MINUTE);
    await settled(o, 1);
    expect(syncs()[0]?.cwd).toBe(p.path);
  });

  it('syncs an index that the person made in a terminal long after the start', { timeout: TIMEOUT }, async () => {
    const p = pc.project('later');
    const o = start([p]);
    await o.projects.ready({ program: pc.program, database: { kind: 'shared' } });
    // The look after a start, and one after a change, find no index.
    vi.advanceTimersByTime(QUIET_MS);
    await settled(o, 0);
    change(o, p);
    vi.advanceTimersByTime(MAX_WAIT_MS);
    await settled(o, 0);
    expect(o.status(p)?.text).toMatch(/^Not indexed/);

    mkdirSync(path.dirname(db(p)));
    writeFileSync(db(p), 'old');
    change(o, p, ['.spannercg/spannercg.db', 'spannercg.json']);
    code(p, 'newName');
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    // Not through `synced`: that would look at the projects by itself.
    await until(() => expect(o.status(p)?.text).toMatch(/^Up to date/));
    expect(readFileSync(db(p), 'utf8')).toBe('newName');
    expect(syncs()).toHaveLength(1);
  });

  it('a change during the first index is synced after it', { timeout: TIMEOUT }, async () => {
    const p = pc.project('fresh');
    code(p, 'oldName');
    const o = start([p]);
    await o.projects.ready({ program: pc.program, database: NONE });
    await until(() => expect(pc.runs()).toHaveLength(1));
    code(p, 'newName');
    change(o, p);
    await until(() => expect(o.status(p)?.text).toMatch(/^Indexed/));
    vi.advanceTimersByTime(QUIET_MS);
    await synced(o, 1);
    expect(readFileSync(db(p), 'utf8')).toBe('newName');
  });
});

describe('spannercg sync: failures', () => {
  it('waits 1, 5, then 30 minutes, whatever changes meanwhile; the old index stays, and a success clears the error', { timeout: TIMEOUT }, async () => {
    const p = indexed();
    const o = await running(p);
    pc.mode('sync-fail');
    const states: string[] = [];
    let failures = 0;
    o.ctx.log.warn = () => void failures++;
    const set = o.ctx.status.set.bind(o.ctx.status);
    o.ctx.status.set = async (s) => (states.push(`${s.state} ${s.text}`), set(s));
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    await until(() => expect(o.status(p)?.state).toBe('error'));
    const shown = o.status(p);
    expect(shown).toMatchObject({ text: expect.stringMatching(/^Out of date since .*\d/), detail: expect.stringContaining('[ERR] Failed to sync: database is locked'), actions: [{ command: SYNC, title: 'Retry' }] });

    let n = 2;
    /** Run `n` has failed, so the next wait has begun. */
    const over = () => until(() => expect([syncs().length, failures]).toEqual([n, n - 1]));
    await over();
    for (const wait of [...RETRY_MS, RETRY_MS[2]!, RETRY_MS[2]!]) {
      await settled(o, n);
      for (let i = 0; i < 9; i++) {
        change(o, p);
        vi.advanceTimersByTime(wait / 10);
      }
      vi.advanceTimersByTime(wait / 10 - 1);
      await settled(o, n);
      vi.advanceTimersByTime(1);
      n++;
      await over();
    }
    expect(RETRY_MS).toEqual([1, 5, 30].map((m) => m * MINUTE));
    await settled(o, n);
    // The same status all along: a new one would be a new toast.
    expect(o.status(p)).toEqual(shown);
    expect(states.filter((s) => s.startsWith('working'))).toHaveLength(1);
    expect(readFileSync(db(p), 'utf8')).toBe('oldName');

    pc.mode('ok');
    code(p, 'newName');
    vi.advanceTimersByTime(RETRY_MS[2]!);
    await synced(o, n + 1);
    expect(o.status(p)).toMatchObject({ state: 'ok', text: expect.stringMatching(/^Up to date/) });
    // And the waits start over.
    pc.mode('sync-fail');
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    n += 2;
    failures++; // the run that worked
    await over();
    vi.advanceTimersByTime(RETRY_MS[0]!);
    n++;
    await over();
  });

  it('waits the full minute also when a change became due while the sync that fails still ran', { timeout: TIMEOUT }, async () => {
    const p = indexed();
    const o = await running(p);
    pc.mode('sync-hold');
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    await until(() => expect(syncs()).toHaveLength(2));
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    pc.mode('sync-fail');
    pc.release();
    await until(() => expect(o.status(p)?.state).toBe('error'));
    vi.advanceTimersByTime(RETRY_MS[0]! - 1);
    await settled(o, 2);
    vi.advanceTimersByTime(1);
    await until(() => expect(syncs()).toHaveLength(3));
  });

  it('a change during the try that works is synced too', { timeout: TIMEOUT }, async () => {
    const p = indexed();
    const o = await running(p);
    pc.mode('sync-fail');
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    await until(() => expect(o.status(p)?.state).toBe('error'));
    pc.mode('sync-hold');
    vi.advanceTimersByTime(RETRY_MS[0]!);
    await until(() => expect(syncs()).toHaveLength(3));
    change(o, p);
    pc.release();
    await until(() => expect(o.status(p)?.state).toBe('ok'));
    code(p, 'newName');
    vi.advanceTimersByTime(QUIET_MS);
    await synced(o, 4);
    expect(readFileSync(db(p), 'utf8')).toBe('newName');
  });

  it('Retry syncs at once, also with automatic sync off', { timeout: TIMEOUT }, async () => {
    const p = indexed();
    const o = await running(p);
    pc.mode('sync-fail');
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    await until(() => expect(o.status(p)?.state).toBe('error'));
    o.settings.set('spannercg.autoSync', false);
    pc.mode('ok');
    await o.projects.sync(p.id);
    await synced(o, 3);
    expect(o.status(p)?.state).toBe('ok');
  });
});

describe('spannercg sync: the database', () => {
  it('sends the changes to the local database that has the project, and to no other', { timeout: TIMEOUT }, async () => {
    const p = pc.project('billing');
    const o = start([p]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await until(() => expect(o.status(p)?.detail).toContain('In the database as'));
    pc.connect('cloud');
    code(p, 'newName');
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    await synced(o, 1);
    expect(pc.graph()).toEqual({ target: LOCAL.endpoint, repoId: repoIdFor(p), code: 'newName' });
    expect(o.status(p)).toMatchObject({ state: 'ok', text: expect.stringMatching(/^Up to date/), detail: expect.stringContaining('In the database as') });
  });

  it('never syncs a project that only reads a shared graph, and publishes nothing there', { timeout: TIMEOUT }, async () => {
    const [reader, both] = [pc.project('reader'), indexed('both')];
    for (const p of [reader, both]) writeFileSync(path.join(p.path, 'spannercg.json'), `{"repoId":"acme/${p.name}"}`);
    const o = start([reader, both]);
    await o.projects.ready({ program: pc.program, database: { kind: 'shared' } });
    for (const p of [reader, both]) change(o, p);
    await synced(o, 1);
    vi.advanceTimersByTime(QUIET_MS);
    await synced(o, 2);
    // The one with an index of its own gets that brought up to date, with an empty id: on this computer only.
    expect(syncs().map((r) => [r.cwd, r.repoId])).toEqual([[both.path, ''], [both.path, '']]);
    expect(pc.graph()).toBeUndefined();
  });

  it('waits for a database that is down, keeps the local index right meanwhile, and publishes once it is back', { timeout: TIMEOUT }, async () => {
    const p = pc.project('patient');
    const o = start([p]);
    await o.projects.cli(pc.program);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await until(() => expect(o.status(p)?.detail).toContain('In the database as'));
    await o.projects.ready(undefined);
    code(p, 'newName');
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    await synced(o, 1);
    expect(readFileSync(db(p), 'utf8')).toBe('newName');
    expect(o.status(p)).toMatchObject({ state: 'attention', text: 'Up to date on this computer; the database is not running' });
    vi.advanceTimersByTime(60 * MINUTE);
    await settled(o, 1);

    await o.projects.ready({ program: pc.program, database: LOCAL });
    await synced(o, 2);
    expect(pc.graph()?.code).toBe('newName');
    expect(o.status(p)?.state).toBe('ok');
  });

  it('takes a database that spannercg cannot reach for one to wait for, and any other refusal for a note: the index that agents read is right', { timeout: TIMEOUT }, async () => {
    const p = pc.project('refused');
    const o = start([p]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await until(() => expect(o.status(p)?.detail).toContain('In the database as'));
    pc.mode('sync-unreached');
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    await synced(o, 1);
    expect(o.status(p)).toMatchObject({ state: 'attention', text: expect.stringContaining('the database is not running') });
    pc.mode('sync-refused');
    vi.advanceTimersByTime(RETRY_MS[0]! - 1);
    await settled(o, 1);
    vi.advanceTimersByTime(1);
    await until(() => expect(o.status(p)).toMatchObject({ state: 'ok', text: expect.stringMatching(/^Up to date, last sync/), detail: expect.stringContaining('PERMISSION_DENIED'), actions: [{ command: SYNC, title: 'Retry' }] }));
    pc.mode('ok');
    vi.advanceTimersByTime(RETRY_MS[1]!);
    await synced(o, 3);
    expect(o.status(p)).toMatchObject({ state: 'ok', detail: expect.not.stringContaining('PERMISSION_DENIED') });
    expect(o.status(p)?.actions).toBeUndefined();
  });

  it('a value too large for the local database is no error, is not tried in a loop, and a rebuild is offered', { timeout: TIMEOUT }, async () => {
    const p = pc.project('large');
    const o = start([p]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await until(() => expect(o.status(p)?.detail).toContain('In the database as'));
    const states: string[] = [];
    const set = o.ctx.status.set.bind(o.ctx.status);
    o.ctx.status.set = async (s) => (states.push(s.state), set(s));
    pc.mode('sync-too-large');
    code(p, 'newName');
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    await synced(o, 1);
    expect(readFileSync(db(p), 'utf8')).toBe('newName');
    expect(o.status(p)).toMatchObject({ state: 'ok', text: expect.stringMatching(/^Up to date, last sync/), detail: expect.stringContaining('exceeds the maximum size limit'), actions: [{ command: REBUILD, title: 'Rebuild index…' }] });
    await settled(o, 1);
    // A change of the code is still synced without a long wait.
    code(p, 'newerName');
    change(o, p);
    vi.advanceTimersByTime(QUIET_MS);
    await synced(o, 2);
    expect(readFileSync(db(p), 'utf8')).toBe('newerName');
    expect(states).not.toContain('error');
    expect(states).not.toContain('attention');
  });
});
