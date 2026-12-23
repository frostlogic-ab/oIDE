import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CANCEL, createQueue, INDEX, repoIdFor, targetEnv } from '../dist/projects.js';
import { LOCAL, Projects } from './projects-stand-in.test.helper.js';

const TIMEOUT = 60_000;
const soon = { timeout: 20_000, interval: 20 };

/** Runs `fn` on a computer of its own, so the tests run side by side. */
const on = (fn: (pc: Projects) => Promise<void>) => async () => {
  const pc = new Projects();
  try {
    await fn(pc);
  } finally {
    pc.dispose();
  }
};
const db = (p: { path: string }) => path.join(p.path, '.spannercg', 'spannercg.db');
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.concurrent('spannercg projects: indexed by itself', () => {
  it('indexes two projects one after the other, then one that is added later, each in its main checkout', { timeout: TIMEOUT }, on(async (pc) => {
    const [a, b, c] = [pc.project('billing'), pc.project('R&D shop'), pc.project('later')];
    // An agent's worktree of a project: never a place to index.
    const worktree = path.join(pc.s.dir, 'worktrees', 'billing-agent');
    mkdirSync(worktree, { recursive: true });
    const o = pc.start([a, b]);
    await o.projects.refresh();
    expect(pc.runs()).toEqual([]);

    await o.projects.ready({ program: pc.program, database: LOCAL });
    expect(o.status(b)).toMatchObject({ state: 'working', text: 'Waiting to be indexed', actions: [{ command: CANCEL, title: 'Cancel' }] });
    await vi.waitFor(() => expect(o.status(b)?.text).toMatch(/^Indexed .*\d/), soon);
    expect(o.status(a)).toMatchObject({ state: 'ok', text: expect.stringMatching(/^Indexed .*\d/) });

    await o.change([a, b, c]);
    await vi.waitFor(() => expect(o.status(c)?.state).toBe('ok'), soon);
    expect(pc.runs()).toEqual([a, b, c].map((p) => ({ args: 'index', cwd: p.path, repoId: repoIdFor(p), overlap: false })));
    expect(pc.repos()).toEqual([a, b, c].map(repoIdFor));
    expect(existsSync(path.join(worktree, '.spannercg'))).toBe(false);
  }));

  it('skips an indexed project and one bound by spannercg.json, and leaves both as they are', { timeout: TIMEOUT }, on(async (pc) => {
    const [local, bound] = [pc.project('local'), pc.project('bound')];
    mkdirSync(path.dirname(db(local)));
    writeFileSync(db(local), 'theirs');
    writeFileSync(path.join(bound.path, 'spannercg.json'), '{"repoId":"acme/bound"}');
    pc.publish('acme/bound');
    const o = pc.start([local, bound]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    expect(o.status(local)).toMatchObject({ state: 'ok', text: expect.stringMatching(/^Indexed/), detail: expect.stringContaining('oIDE did not make this index') });
    expect(o.status(bound)?.state).toBe('ok');
    expect(pc.runs()).toEqual([]);
    expect(readFileSync(db(local), 'utf8')).toBe('theirs');
  }));

  it('runs nothing in an untrusted project until it is trusted', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('stranger', { trusted: false });
    const o = pc.start([p]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await o.projects.request(p.id);
    expect(o.status(p)).toMatchObject({ state: 'attention', text: 'Trust this project to index it' });
    expect(pc.runs()).toEqual([]);
    await o.change([{ ...p, trusted: true }]);
    await vi.waitFor(() => expect(o.status(p)?.state).toBe('ok'), soon);
  }));

  it('with a shared database (Cloud Spanner) indexes nothing by itself, and publishes nothing when asked', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('secret');
    const o = pc.start([]);
    await o.projects.ready({ program: pc.program, database: { kind: 'shared' } });
    await o.change([p]);
    await o.projects.refresh();
    expect(pc.runs()).toEqual([]);
    expect(o.status(p)).toMatchObject({ state: 'attention', actions: [{ command: INDEX, title: 'Index on this computer' }] });

    await o.projects.request(p.id);
    await vi.waitFor(() => expect(o.status(p)?.state).toBe('ok'), soon);
    // An empty id: spannercg then keeps it local, whatever spannercg.json says.
    expect(pc.runs()).toMatchObject([{ args: 'index', repoId: '' }]);
    expect(pc.repos()).toEqual([]);
  }));

  it('indexes on this computer without a database, and publishes that once there is a local one', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('shop');
    const o = pc.start([p]);
    await o.projects.ready({ program: pc.program, database: { kind: 'none' } });
    await vi.waitFor(() => expect(o.status(p)?.state).toBe('ok'), soon);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await vi.waitFor(() => expect(o.status(p)?.detail).toContain(`In the database as "${repoIdFor(p)}"`), soon);
    // The second one leaves .spannercg/, which agents may have open, alone.
    expect(pc.runs().map((r) => [r.args, r.repoId])).toEqual([['index', ''], ['index --no-local-state', repoIdFor(p)]]);
  }));

  it('says so when the index belongs to another database, and indexes again only when asked', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('bound');
    writeFileSync(path.join(p.path, 'spannercg.json'), '{"repoId":"acme/bound"}');
    const o = pc.start([p]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    expect(o.status(p)).toMatchObject({ state: 'attention', text: 'The index belongs to a database that is not connected', detail: expect.stringContaining('acme/bound'), actions: [{ command: INDEX, title: 'Index again' }] });
    expect(pc.runs()).toEqual([]);
    await o.projects.request(p.id);
    await vi.waitFor(() => expect(o.status(p)?.state).toBe('ok'), soon);
    expect(pc.repos()).toEqual(['acme/bound']);
  }));

  it('hides .spannercg/ from git once, and says when spannercg.json is new', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('repo');
    const git = pc.git(p);
    pc.mode('json');
    const o = pc.start([p]);
    await o.projects.ready({ program: pc.program, database: { kind: 'none' } });
    await vi.waitFor(() => expect(o.status(p)).toMatchObject({ state: 'ok', text: expect.stringMatching(/; spannercg\.json is new$/), detail: expect.stringContaining('oIDE does not commit it') }), soon);
    expect(git('status', '--porcelain', '--untracked-files=all').trim()).toBe('?? spannercg.json');
    expect(git('log', '--oneline')).toBe('');

    // Once the person has it in git it is not new any more.
    git('add', 'spannercg.json');
    await o.projects.refresh();
    expect(o.status(p)?.text).not.toContain('spannercg.json');
    expect(o.status(p)?.detail).not.toContain('commit');
  }));

  it('does not call a spannercg.json new that was there before', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('census');
    pc.git(p);
    writeFileSync(path.join(p.path, 'spannercg.json'), '{"exclude":["fixtures/**"]}');
    pc.mode('json');
    const o = pc.start([p]);
    await o.projects.ready({ program: pc.program, database: { kind: 'none' } });
    await vi.waitFor(() => expect(o.status(p)?.state).toBe('ok'), soon);
    expect(o.status(p)?.text).not.toContain('spannercg.json');
  }));

  it('publishes nothing to Cloud Spanner when the person connects to it while oIDE runs', { timeout: TIMEOUT }, on(async (pc) => {
    const [a, b] = [pc.project('before'), pc.project('after')];
    let connected = true;
    const o = pc.start([a], {
      isConnected: async () => {
        // As omni.js does: it looks again, and tells what there is now.
        if (!connected) void o.projects.ready(undefined).then(() => o.projects.ready({ program: pc.program, database: { kind: 'shared' } }));
        return connected;
      },
    });
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await vi.waitFor(() => expect(o.status(a)?.state).toBe('ok'), soon);

    pc.connect('cloud');
    connected = false;
    await o.change([a, b]);
    await vi.waitFor(() => expect(o.status(b)).toMatchObject({ state: 'attention', actions: [{ command: INDEX, title: 'Index on this computer' }] }), soon);
    expect(pc.runs()).toHaveLength(1);
    expect(pc.databases()).toEqual({ [LOCAL.endpoint]: [repoIdFor(a)] });
  }));

  it('ties every run to the local database, also when the connection changes after the last look', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('pinned');
    const o = pc.start([p]);
    pc.connect('cloud');
    // Published before, so that drop-repo runs too.
    writeFileSync(path.join(pc.s.dir, 'repos.json'), JSON.stringify({ [LOCAL.endpoint]: [repoIdFor(p)], cloud: [repoIdFor(p)] }));
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await vi.waitFor(() => expect(o.status(p)?.state).toBe('ok'), soon);
    expect(pc.runs().map((r) => r.args.split(' ')[0])).toEqual(['index', 'drop-repo', 'index']);
    expect(pc.databases()).toEqual({ [LOCAL.endpoint]: [repoIdFor(p)], cloud: [repoIdFor(p)] });
    expect(targetEnv(LOCAL)).toEqual({ SPANNERCG_SPANNER_BACKEND: 'omni', SPANNERCG_SPANNER_ENDPOINT: 'localhost:15010', SPANNERCG_REGISTRY_DATABASE: 'codegraph-registry' });
  }));
});

describe.concurrent('spannercg projects: jobs that do not finish', () => {
  it('cancelling ends the process and its children, and the project is not indexed, also after a restart', { timeout: TIMEOUT }, on(async (pc) => {
    const [p, next] = [pc.project('big'), pc.project('next')];
    pc.mode('hang');
    const o = pc.start([p, next]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await vi.waitFor(() => expect(pc.pids()).toHaveLength(2), soon);
    const pids = pc.pids();
    expect(pids.every(alive)).toBe(true);
    expect(o.status(p)).toMatchObject({ state: 'working', text: 'Indexing…', actions: [{ command: CANCEL }] });

    pc.mode('ok');
    await o.projects.cancel(p.id);
    await vi.waitFor(() => expect(pids.some(alive)).toBe(false), soon);
    await vi.waitFor(() => expect(o.status(p)).toMatchObject({ state: 'attention', text: 'Indexing was cancelled', actions: [{ command: INDEX, title: 'Index now' }] }), soon);
    expect(existsSync(path.join(p.path, '.spannercg'))).toBe(false);
    await vi.waitFor(() => expect(o.status(next)?.state).toBe('ok'), soon);

    o.projects.dispose();
    const again = pc.start([p, next]);
    const before = pc.runs().length;
    await again.projects.ready({ program: pc.program, database: LOCAL });
    expect(again.status(p)?.text).toBe('Indexing was cancelled');
    expect(pc.runs()).toHaveLength(before);
    await again.projects.request(p.id);
    await vi.waitFor(() => expect(again.status(p)?.state).toBe('ok'), soon);
  }));

  it('a waiting project can be cancelled before it starts', { timeout: TIMEOUT }, on(async (pc) => {
    const [a, b] = [pc.project('a'), pc.project('b')];
    pc.mode('hang');
    const o = pc.start([a, b]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await o.projects.cancel(b.id);
    expect(o.status(b)?.text).toBe('Indexing was cancelled');
    await vi.waitFor(() => expect(pc.pids()).toHaveLength(2), soon);
    expect(pc.runs().map((r) => r.cwd)).toEqual([a.path]);
  }));

  it('stops when the project is removed, or the extension is turned off for it', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('gone');
    pc.mode('hang');
    const o = pc.start([p]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await vi.waitFor(() => expect(pc.pids()).toHaveLength(2), soon);
    const pids = pc.pids();
    await o.change([]);
    await vi.waitFor(() => expect(pids.some(alive)).toBe(false), soon);
    await vi.waitFor(() => expect(existsSync(path.join(p.path, '.spannercg'))).toBe(false), soon);

    pc.mode('ok');
    await o.change([p]);
    await vi.waitFor(() => expect(o.status(p)?.state).toBe('ok'), soon);
  }));

  it('does an index that the end of oIDE cut short again, instead of taking it as finished', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('cut');
    pc.mode('hang');
    const first = pc.start([p]);
    await first.projects.ready({ program: pc.program, database: LOCAL });
    await vi.waitFor(() => expect(pc.pids()).toHaveLength(2), soon);
    const pids = pc.pids();
    first.projects.dispose();
    await vi.waitFor(() => expect(pids.some(alive)).toBe(false), soon);
    expect(readFileSync(db(p), 'utf8')).toBe('half');

    // It had come as far as the database: that is oIDE's own entry, and is made anew.
    pc.publish(repoIdFor(p));
    pc.mode('ok');
    const next = pc.start([p]);
    await next.projects.ready({ program: pc.program, database: LOCAL });
    await vi.waitFor(() => expect(next.status(p)?.state).toBe('ok'), soon);
    expect(readFileSync(db(p), 'utf8')).toBe('whole');
    expect(pc.runs().slice(1).map((r) => r.args)).toEqual(['index', `drop-repo ${repoIdFor(p)} --yes`, 'index']);
  }));

  it('never deletes what is published under an id that oIDE did not choose', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('shared-id');
    writeFileSync(path.join(p.path, 'spannercg.json'), '{"repoId":"acme/shared"}');
    const o = pc.start([p]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    // Someone else publishes it just before the person asks for it here.
    pc.publish('acme/shared');
    await o.projects.request(p.id);
    await vi.waitFor(() => expect(o.status(p)).toMatchObject({ state: 'error', detail: expect.stringContaining('already has remote codebase knowledge') }), soon);
    expect(pc.repos()).toEqual(['acme/shared']);
  }));

  it('waits for a run that spannercg still takes for a live one', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('live');
    pc.mode('active-once');
    const o = pc.start([p]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await vi.waitFor(() => expect(o.status(p)?.state).toBe('ok'), soon);
    expect(pc.runs()).toHaveLength(2);
  }));

  it("shows spannercg's own error, does not try again by itself, and Retry runs it again", { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('broken');
    pc.mode('fail');
    const o = pc.start([p]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await vi.waitFor(() => expect(o.status(p)).toMatchObject({ state: 'error', text: 'Indexing failed', detail: '[ERR] Failed to index: boom', actions: [{ command: INDEX, title: 'Retry' }] }), soon);
    await o.change([p]);
    await o.projects.refresh();
    expect(pc.runs()).toHaveLength(1);

    pc.mode('ok');
    await o.projects.request(p.id);
    await vi.waitFor(() => expect(o.status(p)?.state).toBe('ok'), soon);
    expect(pc.runs()).toHaveLength(2);
  }));

  for (const [mode, text] of [['publish-fail', 'Publishing failed: ECONNREFUSED'], ['silent', 'not in the database']] as const) {
    it(`does not call a project indexed when publishing did not work (${mode})`, { timeout: TIMEOUT }, on(async (pc) => {
      const p = pc.project('unpublished');
      pc.mode(mode);
      const o = pc.start([p]);
      await o.projects.ready({ program: pc.program, database: LOCAL });
      await vi.waitFor(() => expect(o.status(p)).toMatchObject({ state: 'error', detail: expect.stringContaining(text) }), soon);
    }));
  }

  it('does not take an unread database for a published project, and publishes it once it can be read', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('unconfirmed');
    pc.mode('unconfirmed');
    const o = pc.start([p]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await vi.waitFor(() => expect(o.status(p)).toMatchObject({ state: 'error', detail: expect.stringContaining('could not be confirmed') }), soon);
    expect(readFileSync(path.join(pc.s.storagePath, 'projects.json'), 'utf8')).not.toContain('repoId');

    pc.mode('ok');
    pc.readable();
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await vi.waitFor(() => expect(o.status(p)).toMatchObject({ state: 'ok', detail: expect.stringContaining('In the database as') }), soon);
  }));

  it('fails, once, when spannercg says it worked but leaves no index', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('empty');
    pc.mode('no-index');
    const o = pc.start([p]);
    await o.projects.ready({ program: pc.program, database: { kind: 'none' } });
    await vi.waitFor(() => expect(o.status(p)).toMatchObject({ state: 'error', detail: expect.stringContaining('left no index'), actions: [{ command: INDEX, title: 'Retry' }] }), soon);
    await o.projects.refresh();
    await o.projects.refresh();
    expect(pc.runs()).toHaveLength(1);
  }));

  it('starts nothing new while the database is down, and goes on when it is back', { timeout: TIMEOUT }, on(async (pc) => {
    const p = pc.project('patient');
    const o = pc.start([p]);
    await o.projects.request(p.id);
    expect(o.status(p)).toMatchObject({ state: 'attention', text: "Waiting for spannercg's setup" });
    await o.projects.ready(undefined);
    expect(pc.runs()).toEqual([]);
    await o.projects.ready({ program: pc.program, database: LOCAL });
    await vi.waitFor(() => expect(o.status(p)?.state).toBe('ok'), soon);
  }));
});

describe('spannercg queue', () => {
  it('runs one job at a time, never two for a project, and goes on after a failure', async () => {
    const q = createQueue();
    const log: string[] = [];
    const job = (name: string) => async () => {
      log.push(`${name} starts`);
      await new Promise((r) => setTimeout(r, 5));
      log.push(`${name} ends`);
      if (name === 'a') throw new Error('boom');
    };
    expect([q.add('a', job('a')), q.add('a', job('a again')), q.add('b', job('b')), q.add('c', job('c'))]).toEqual([true, false, true, true]);
    q.cancel('b');
    await vi.waitFor(() => expect(q.has('c')).toBe(false));
    expect(log).toEqual(['a starts', 'a ends', 'c starts', 'c ends']);
  });

  it('gives each project an id whose first 27 characters are its own', () => {
    const p = { id: '1', name: 'A very long project name, 100% & more', path: '/x', trusted: true };
    const ids = [repoIdFor(p), repoIdFor({ ...p, id: '2' }), repoIdFor({ ...p, name: '日本' })];
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) expect(id).toMatch(/^[a-z0-9][a-z0-9-]{0,26}$/);
  });
});
