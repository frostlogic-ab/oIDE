import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ConfirmOptions, ProjectInfo } from '@oide/extension-api';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { activate } from '../dist/host.js';
import { repoIdFor } from '../dist/projects.js';
import { existingSetup, programCommand, resolveBinary } from '../dist/spannercg.js';
import { MAX_WAIT_MS } from '../dist/sync.js';
import { Computer } from './omni-stand-in.test.helper.js';
import { standInContext } from './stand-in.test.helper.js';

const dirs: string[] = [];
const cleanups: (() => void)[] = [];

function tmp(prefix: string): string {
  const d = mkdtempSync(path.join(os.tmpdir(), `oide-spannercg-${prefix}-`));
  dirs.push(d);
  return d;
}

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const soon = { timeout: 30_000, interval: 50 };

/** The extension as oIDE starts it, on a computer with Docker and, unless `cli` is false, spannercg on PATH. */
function start(opts: { cli?: boolean; trusted?: boolean; answer?: (q: ConfirmOptions) => boolean; before?: (dir: string) => void } = {}) {
  const pc = new Computer();
  if (opts.cli === false) pc.s.remove('spannercg');
  for (const key of Object.keys(process.env)) if (/^path$/i.test(key) && key !== 'PATH') vi.stubEnv(key, undefined);
  for (const [key, value] of Object.entries(pc.s.env)) vi.stubEnv(key, value);
  const project = { id: 'p1', name: 'billing', path: path.join(pc.s.dir, 'billing'), trusted: opts.trusted ?? true };
  mkdirSync(project.path);
  opts.before?.(project.path);
  const c = standInContext(pc.s.storagePath, opts.answer);
  c.projects.push(project);
  activate(c.ctx);
  cleanups.push(() => {
    for (const d of c.ctx.subscriptions) d.dispose();
    pc.dispose();
  });
  const setUp = async (projectId = 'p1') => ((await c.commands.get('spannercg.setupProject')!({ projectId, projectPath: 'C:\\somewhere\\else' })) as { message: string }).message;
  return { ...c, pc, project, setUp, projectState: () => c.projectStatus.get('p1') };
}

describe('spannercg host: Set up spannercg', () => {
  it('registers the project-menu command and every button', () => {
    const { commands } = start({ cli: false, answer: () => false });
    expect([...commands.keys()].sort()).toEqual(
      ['spannercg.setupProject', 'spannercg.indexProject', 'spannercg.cancelIndex', 'spannercg.syncProject', 'spannercg.rebuildProject', 'spannercg.removeProject', 'spannercg.projectStatus', 'spannercg.omniUse', 'spannercg.omniCheck', 'spannercg.omniRemove', 'spannercg.omniLicence', 'spannercg.omniGetDocker', 'spannercg.cloudConnect', 'spannercg.cloudSignIn', 'spannercg.cloudCancelSignIn', 'spannercg.cloudGetGcloud', 'spannercg.cloudGuide', 'spannercg.publishProject', 'spannercg.install', 'spannercg.openNodejs'].sort(),
    );
  });

  it('indexes a project by itself once the CLI is found, without a database', { timeout: 60_000 }, async () => {
    const c = start();
    await vi.waitFor(() => expect(c.projectState()?.text).toMatch(/^Indexed/), soon);
    expect(c.questions).toEqual([]);
    // The index is there and the database is not: that is what is missing.
    expect(await c.setUp()).toMatch(/^billing is already indexed\. Setting up what else spannercg needs/);
    await vi.waitFor(() => expect(c.status()?.text).toBe('Local Spanner Omni is running'), soon);
    await vi.waitFor(() => expect(c.projectState()?.detail).toMatch(/^In the database as/), soon);
    expect(await c.setUp()).toMatch(/^billing is already indexed; nothing was changed/);
    expect(c.questions).toHaveLength(1);
  });

  it('installs a missing CLI also when the project has a repoId or an index already, and does not promise agents the tools', { timeout: 60_000 }, async () => {
    const c = start({ cli: false, answer: () => false, before: (dir) => writeFileSync(path.join(dir, 'spannercg.json'), '{"repoId":"acme/billing"}') });
    await vi.waitFor(() => expect(c.projectState()).toMatchObject({ state: 'attention', text: 'Indexed, but there is no spannercg that starts', actions: [{ command: 'spannercg.setupProject' }] }), soon);
    expect(c.questions).toHaveLength(1);
    // Nothing reads that graph yet, so the menu offers Set up.
    expect(c.stateChanges).toEqual([]);
    const message = await c.setUp();
    expect(message).toMatch(/^billing is already indexed\. Setting up what else spannercg needs/);
    expect(message).not.toContain('get spannercg');
    await vi.waitFor(() => expect(c.questions.map((q) => q.title)).toEqual(['Install spannercg', 'Install spannercg']), soon);
  });

  it('starts whatever is missing: the CLI, the database, then the index, and answers at once', { timeout: 60_000 }, async () => {
    let yes = false;
    const c = start({ cli: false, answer: () => yes });
    await vi.waitFor(() => expect(c.status()?.text).toBe('spannercg is not installed'), soon);
    expect(c.projectState()).toBeUndefined();

    yes = true;
    // What the install would bring; its own tests cover how.
    c.settings.set('spannercg.path', c.pc.spannercg);
    c.pc.s.program('spannercg', `"${process.execPath}" "${path.join(c.pc.s.dir, 'spannercg.mjs')}" "${path.join(c.pc.s.dir, 'docker.json')}" "${path.join(c.pc.s.dir, 'spannercg.log')}" %*`, `exec "${process.execPath}" "${path.join(c.pc.s.dir, 'spannercg.mjs')}" "${path.join(c.pc.s.dir, 'docker.json')}" "${path.join(c.pc.s.dir, 'spannercg.log')}" "$@"`);
    expect(await c.setUp()).toMatch(/^Setting up spannercg in billing\. Its status is in/);
    await vi.waitFor(() => expect(c.status()?.text).toBe('Local Spanner Omni is running'), soon);
    await vi.waitFor(() => expect(c.projectState()).toMatchObject({ state: 'ok', detail: expect.stringMatching(/^In the database as "billing-/) }), soon);
    expect(c.questions.map((q) => q.title)).toEqual(['Install spannercg', 'Use local Spanner Omni']);
    expect(existsSync(path.join(c.project.path, '.spannercg'))).toBe(true);
  });

  it('starts nothing for an untrusted project, or for one the extension is off for', { timeout: 60_000 }, async () => {
    const c = start({ trusted: false });
    expect(await c.setUp()).toBe('Trust billing to index it. Nothing was started.');
    await expect(c.setUp('other')).rejects.toThrow('spannercg is not on for this project');
    await vi.waitFor(() => expect(c.projectState()?.text).toBe('Trust this project to index it'), soon);
    expect(c.questions).toEqual([]);
  });

  it('treats a committed spannercg.json with a repoId as set up, but not one with only excludes', async () => {
    const project = tmp('project');
    expect(await existingSetup(project)).toBeUndefined();
    writeFileSync(path.join(project, 'spannercg.json'), JSON.stringify({ excludes: ['fixtures/**'] }));
    expect(await existingSetup(project)).toBeUndefined();
    writeFileSync(path.join(project, 'spannercg.json'), JSON.stringify({ repoId: 'billing' }));
    expect(await existingSetup(project)).toBe('spannercg.json');
    mkdirSync(path.join(project, '.spannercg'));
    expect(await existingSetup(project)).toBe('.spannercg/');
  });
});

type Item = 'syncProject' | 'cancelIndex' | 'rebuildProject' | 'removeProject' | 'projectStatus' | 'setupProject';

/**
 * A computer with spannercg connected to `database`, on which oIDE can start more than once for the projects `names`. Syncs by itself
 * are off unless `autoSync` is set.
 */
function computer(names: string[], { database = 'none' as 'none' | 'local' | 'cloud', autoSync = false } = {}) {
  const pc = new Computer({ reachable: ['localhost:15000', 'team'] });
  for (const key of Object.keys(process.env)) if (/^path$/i.test(key) && key !== 'PATH') vi.stubEnv(key, undefined);
  for (const [key, value] of Object.entries(pc.s.env)) vi.stubEnv(key, value);
  if (database === 'local') pc.connect({ backend: 'omni', endpoint: 'localhost:15000' });
  if (database === 'cloud') pc.connect({ project: 'acme', instance: 'team' });
  const projects = names.map((name): ProjectInfo => ({ id: `id-${name}`, name, path: path.join(pc.s.dir, name), trusted: true }));
  for (const p of projects) mkdirSync(p.path);
  const started: { dispose(): void }[][] = [];
  const stop = () => {
    for (const d of started.splice(0).flat()) d.dispose();
  };
  cleanups.push(() => {
    pc.jobsDo('hold', false);
    stop();
    pc.dispose();
  });
  return {
    pc,
    projects,
    indexed: (p: ProjectInfo) => existsSync(path.join(p.path, '.spannercg')),
    /** The person made this index in a terminal. */
    indexByHand: (p: ProjectInfo) => mkdirSync(path.join(p.path, '.spannercg')),
    /** oIDE starts (again); `answer` is what the person presses. */
    oide(answer: (q: ConfirmOptions) => boolean = () => true) {
      stop();
      const c = standInContext(pc.s.storagePath, answer);
      c.settings.set('spannercg.path', pc.spannercg);
      c.settings.set('spannercg.autoSync', autoSync);
      c.projects.push(...projects);
      activate(c.ctx);
      started.push(c.ctx.subscriptions);
      const choose = async (item: Item, p: ProjectInfo) => (await c.commands.get(`spannercg.${item}`)!({ projectId: p.id })) as { message?: string; openSettings?: boolean };
      const becomes = (p: ProjectInfo, state: string) => vi.waitFor(() => expect(c.projectState.get(p.id)).toBe(state), soon);
      /** oIDE has found the CLI, and looked at its connection. */
      const settled = () => vi.waitFor(() => expect(c.status()?.text).toMatch(/^spannercg is (ready|connected)/), soon);
      return { ...c, choose, becomes, settled };
    },
  };
}
/** Long enough for a job that should not start to have started. */
const quiet = () => new Promise((r) => setTimeout(r, 400));

describe('spannercg host: the project menu', () => {
  it('goes from busy to ready during one setup; Cancel leaves it unfinished, and Set up goes on', { timeout: 60_000 }, async () => {
    const { pc, projects: [p], indexed, oide } = computer(['shop']);
    pc.jobsDo('hold', true);
    const o = oide();
    await o.becomes(p!, 'busy');
    expect(await o.choose('rebuildProject', p!)).toEqual({ message: 'spannercg is already working on shop. Nothing was started.' });
    expect(await o.choose('cancelIndex', p!)).toEqual({ message: 'Cancelled the spannercg job of shop.' });
    await o.becomes(p!, 'failed');
    expect(indexed(p!)).toBe(false);
    expect(await o.choose('cancelIndex', p!)).toEqual({ message: 'No spannercg job waits or runs for shop.' });

    pc.jobsDo('hold', false);
    await o.choose('setupProject', p!);
    await o.becomes(p!, 'ready');
    expect(o.stateChanges).toEqual(['id-shop busy', 'id-shop failed', 'id-shop busy', 'id-shop ready']);
    expect(o.questions.map((q) => q.title)).not.toContain('Rebuild spannercg index');
  });

  it('knows after a start which projects have an index already, also one that was never set up through oIDE', { timeout: 60_000 }, async () => {
    const { pc, projects: [byHand, reader], indexByHand, oide } = computer(['by-hand', 'reader'], { database: 'cloud' });
    indexByHand(byHand!);
    // It reads what a platform team publishes.
    writeFileSync(path.join(reader!.path, 'spannercg.json'), '{"repoId":"acme/reader"}');
    pc.publish('acme/reader');
    const o = oide();
    await o.becomes(byHand!, 'ready');
    await o.becomes(reader!, 'shared');
    expect(pc.jobs()).toEqual([]);
    expect(await o.choose('syncProject', reader!)).toEqual({ message: 'reader has no spannercg index on this computer. Nothing was started.' });
  });

  it('offers Set up when spannercg.json names a graph that cannot be read here', { timeout: 60_000 }, async () => {
    for (const database of ['none', 'local', 'cloud'] as const) {
      const { pc, projects: [p], indexed, oide } = computer(['shop'], { database });
      writeFileSync(path.join(p!.path, 'spannercg.json'), '{"repoId":"acme/shop"}');
      const o = oide();
      await o.settled();
      await vi.waitFor(() => expect(o.projectStatus.get(p!.id)?.text).toBe('The index belongs to a database that is not connected'), soon);
      expect(o.projectState.get(p!.id)).toBe('none');
      expect(pc.jobs()).toEqual([]);
      await o.choose('setupProject', p!);
      await o.becomes(p!, 'ready');
      expect(indexed(p!)).toBe(true);
    }
  });

  it('is failed when the setup never finished', { timeout: 60_000 }, async () => {
    const { pc, projects: [p], oide } = computer(['shop']);
    pc.jobsDo('fail', true);
    const o = oide();
    await o.becomes(p!, 'failed');
    expect(o.projectStatus.get(p!.id)).toMatchObject({ state: 'error', detail: '[ERR] Failed to index: boom' });
  });

  it('Rebuild and Remove do nothing after a no, and run once after a yes', { timeout: 60_000 }, async () => {
    const { pc, projects: [p], indexed, indexByHand, oide } = computer(['shop']);
    indexByHand(p!);
    let yes = false;
    const o = oide(() => yes);
    await o.settled();
    await o.becomes(p!, 'ready');
    for (const item of ['rebuildProject', 'removeProject'] as const) expect(await o.choose(item, p!)).toEqual({ message: 'Nothing was changed.' });
    await quiet();
    expect(pc.jobs()).toEqual([]);
    expect(o.projectState.get(p!.id)).toBe('ready');
    expect(o.questions).toMatchObject([
      { message: 'Rebuild the whole spannercg index of shop?', detail: expect.stringMatching(/can take minutes[^]*Meanwhile agents may get no answers/) },
      { message: 'Remove the spannercg index of shop?', detail: expect.stringContaining(path.join(p!.path)), danger: true },
    ]);
    // The limits of a dialog, and no danger without a deletion.
    for (const q of o.questions) expect([q.title.length <= 80, q.message.length <= 300, q.detail!.length <= 2000, q.detail!.split('\n').length <= 20, q.confirmLabel.length <= 30]).toEqual([true, true, true, true, true]);
    expect(o.questions[0]!.danger).toBeUndefined();

    yes = true;
    expect((await o.choose('rebuildProject', p!)).message).toMatch(/^Rebuilding the spannercg index of shop\./);
    await vi.waitFor(() => expect(pc.jobs()).toEqual(['shop: index']), soon);
    await o.becomes(p!, 'ready');
    await o.choose('removeProject', p!);
    await o.becomes(p!, 'none');
    await quiet();
    expect(pc.jobs()).toEqual(['shop: index', 'shop: uninit --force']);
    expect(indexed(p!)).toBe(false);
  });

  it('Rebuild drops the graph in the local database, then indexes and publishes anew', { timeout: 60_000 }, async () => {
    const { pc, projects: [p], oide } = computer(['shop'], { database: 'local' });
    const id = repoIdFor(p!);
    const o = oide();
    await vi.waitFor(() => expect(pc.published()).toEqual([id]), soon);
    await o.becomes(p!, 'ready');
    await o.choose('rebuildProject', p!);
    expect(o.questions.at(-1)!.detail).toContain(`Its graph "${id}" in Spanner Omni on this computer (localhost:15000) is deleted first`);
    await vi.waitFor(() => expect(pc.jobs()).toEqual(['shop: index', `shop: drop-repo ${id} --yes`, 'shop: index']), soon);
    await o.becomes(p!, 'ready');
    expect(pc.published()).toEqual([id]);
    // The menu's state is set a moment before the status is shown.
    await vi.waitFor(() => expect(o.projectStatus.get(p!.id)).toMatchObject({ state: 'ok', detail: expect.stringContaining(`In the database as "${id}"`) }), soon);
  });

  it('a sync or rebuild that fails leaves the project ready; Sync now works without automatic sync', { timeout: 60_000 }, async () => {
    const { pc, projects: [p], indexByHand, oide } = computer(['shop']);
    indexByHand(p!);
    const o = oide();
    await o.settled();
    await o.becomes(p!, 'ready');
    pc.jobsDo('fail', true);
    expect((await o.choose('syncProject', p!)).message).toMatch(/^Syncing the spannercg index of shop\./);
    await vi.waitFor(() => expect(o.projectStatus.get(p!.id)).toMatchObject({ state: 'error', text: expect.stringMatching(/^Out of date since/), detail: expect.stringContaining('Failed to sync: boom') }), soon);
    await o.becomes(p!, 'ready');
    await o.choose('rebuildProject', p!);
    await vi.waitFor(() => expect(o.projectStatus.get(p!.id)).toMatchObject({ state: 'error', text: 'Rebuilding the index failed', detail: expect.stringContaining('Failed to index: boom') }), soon);
    await o.becomes(p!, 'ready');

    // Now, not once the wait after the error is over.
    pc.jobsDo('fail', false);
    await o.choose('syncProject', p!);
    await vi.waitFor(() => expect(o.projectStatus.get(p!.id)).toMatchObject({ state: 'ok', detail: expect.stringContaining('Last sync: ') }), soon);
    await o.becomes(p!, 'ready');
    expect(pc.jobs()).toEqual(['shop: sync', 'shop: index', 'shop: sync']);
  });

  it('after Remove neither a file change nor a restart indexes the project; Set up does', { timeout: 60_000 }, async () => {
    const { pc, projects: [p], indexed, oide } = computer(['shop'], { autoSync: true });
    writeFileSync(path.join(p!.path, 'spannercg.json'), '{"exclude":["fixtures/**"]}');
    let o = oide();
    await o.becomes(p!, 'ready');
    await o.choose('removeProject', p!);
    await o.becomes(p!, 'none');
    expect(indexed(p!)).toBe(false);
    expect(readFileSync(path.join(p!.path, 'spannercg.json'), 'utf8')).toContain('fixtures');
    const before = pc.jobs();

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    o.filesChanged({ projectId: p!.id, paths: ['src/a.ts'] });
    vi.advanceTimersByTime(MAX_WAIT_MS);
    vi.useRealTimers();
    await quiet();
    expect(o.projectState.get(p!.id)).toBe('none');

    o = oide();
    await vi.waitFor(() => expect(o.projectStatus.get(p!.id)?.text).toBe('Not indexed: its index was removed'), soon);
    await o.settled();
    await quiet();
    expect(pc.jobs()).toEqual(before);
    expect(o.projectState.get(p!.id)).toBe('none');

    await o.choose('setupProject', p!);
    await o.becomes(p!, 'ready');
  });

  it("removing a project's index leaves the graphs of the others in place", { timeout: 60_000 }, async () => {
    const { pc, projects: [a, b, c], indexed, indexByHand, oide } = computer(['a', 'b', 'c'], { database: 'local' });
    const o = oide();
    await vi.waitFor(() => expect(pc.published()).toEqual([a!, b!, c!].map(repoIdFor)), soon);
    await o.becomes(a!, 'ready');
    await o.choose('removeProject', a!);
    await o.becomes(a!, 'none');
    expect(pc.published()).toEqual([b!, c!].map(repoIdFor));
    expect(pc.jobs().filter((j) => /drop-repo|uninit/.test(j))).toEqual([`a: drop-repo ${repoIdFor(a!)} --yes`, 'a: uninit --force']);
    expect([a!, b!, c!].map(indexed)).toEqual([false, true, true]);

    // The repo itself names a graph: the one of another project, or a command.
    for (const repoId of [repoIdFor(b!), 'x&calc']) {
      writeFileSync(path.join(a!.path, 'spannercg.json'), JSON.stringify({ repoId }));
      indexByHand(a!);
      await o.choose('removeProject', a!);
      expect(o.questions.at(-1)!.detail).toContain('oIDE did not publish it');
      await vi.waitFor(() => expect(indexed(a!)).toBe(false), soon);
      await vi.waitFor(() => expect(o.projectStatus.get(a!.id)?.state).not.toBe('working'), soon);
    }
    // Two folders of one repo: the graph that one of them published is the other one's too.
    writeFileSync(path.join(c!.path, 'spannercg.json'), JSON.stringify({ repoId: repoIdFor(b!) }));
    await o.choose('removeProject', b!);
    expect(o.questions.at(-1)!.detail).toContain('another project uses it too');
    await vi.waitFor(() => expect(indexed(b!)).toBe(false), soon);
    expect(pc.published()).toEqual([b!, c!].map(repoIdFor));
    expect(pc.jobs().filter((j) => j.includes('drop-repo'))).toHaveLength(1);
  });

  it('with Cloud Spanner, Remove deletes only the files on this computer', { timeout: 60_000 }, async () => {
    const { pc, projects: [p], indexed, indexByHand, oide } = computer(['shop'], { database: 'cloud' });
    writeFileSync(path.join(p!.path, 'spannercg.json'), '{"repoId":"acme/shop"}');
    pc.publish('acme/shop');
    indexByHand(p!);
    const o = oide();
    await o.settled();
    await o.becomes(p!, 'ready');
    await o.choose('removeProject', p!);
    expect(o.questions.at(-1)!.detail).toContain('oIDE does not delete it');
    expect(o.questions.at(-1)!.detail).toContain('Agents then read the graph "acme/shop" from the database instead.');
    expect(o.questions.at(-1)!.detail).not.toContain('Set up spannercg');
    await vi.waitFor(() => expect(indexed(p!)).toBe(false), soon);
    await quiet();
    expect(pc.jobs()).toEqual(['shop: uninit --force']);
    expect(pc.runs('spannercg').some((r) => r.startsWith('drop-repo'))).toBe(false);
    expect(existsSync(path.join(p!.path, 'spannercg.json'))).toBe(true);

    // Agents still read the shared graph, and the status has the way back.
    await o.becomes(p!, 'shared');
    expect(o.projectStatus.get(p!.id)?.actions).toEqual([{ command: 'spannercg.indexProject', title: 'Index on this computer' }]);
    await o.commands.get('spannercg.indexProject')!({ projectId: p!.id });
    await o.becomes(p!, 'ready');
    expect(indexed(p!)).toBe(true);
    expect(pc.jobs()).toEqual(['shop: uninit --force', 'shop: index']);
    expect(pc.published()).toEqual(['acme/shop']);
  });

  it('Remove changes nothing when spannercg was connected to Cloud Spanner while the question was open', { timeout: 60_000 }, async () => {
    const { pc, projects: [p], indexed, oide } = computer(['shop'], { database: 'local' });
    const o = oide(() => {
      pc.connect({ project: 'acme', instance: 'team' });
      return true;
    });
    await vi.waitFor(() => expect(pc.published()).toHaveLength(1), soon);
    await o.becomes(p!, 'ready');
    await o.choose('removeProject', p!);
    await vi.waitFor(() => expect(o.projectStatus.get(p!.id)?.text).toBe('The index could not be removed'), soon);
    expect(pc.jobs()).toEqual(['shop: index']);
    expect(indexed(p!)).toBe(true);
    await o.becomes(p!, 'ready');
  });

  it('Remove ends the job that runs first', { timeout: 60_000 }, async () => {
    const { pc, projects: [p], indexed, indexByHand, oide } = computer(['shop']);
    indexByHand(p!);
    const o = oide();
    await o.settled();
    await o.becomes(p!, 'ready');
    pc.jobsDo('hold', true);
    await o.choose('syncProject', p!);
    await vi.waitFor(() => expect(pc.jobs()).toEqual(['shop: sync']), soon);
    await o.choose('removeProject', p!);
    await vi.waitFor(() => expect(pc.jobs()).toEqual(['shop: sync', 'shop: uninit --force']), soon);
    pc.jobsDo('hold', false);
    await o.becomes(p!, 'none');
    expect(indexed(p!)).toBe(false);
  });

  it('a cancelled sync does not start again by itself', { timeout: 60_000 }, async () => {
    const { pc, projects: [p], indexByHand, oide } = computer(['shop'], { autoSync: true });
    indexByHand(p!);
    pc.jobsDo('hold', true);
    const o = oide();
    await vi.waitFor(() => expect(pc.jobs()).toEqual(['shop: sync']), soon);
    await o.choose('cancelIndex', p!);
    await o.becomes(p!, 'ready');
    await quiet();
    expect(pc.jobs()).toEqual(['shop: sync']);
  });

  it('Status opens the settings, where the project shows its last sync, its size and the database', { timeout: 60_000 }, async () => {
    const { projects: [p], indexByHand, oide } = computer(['shop']);
    indexByHand(p!);
    const db = new DatabaseSync(path.join(p!.path, '.spannercg', 'spannercg.db'));
    db.exec("CREATE TABLE files (path TEXT); CREATE TABLE nodes (id TEXT); INSERT INTO files VALUES ('a'), ('b'); INSERT INTO nodes VALUES ('1'), ('2'), ('3')");
    db.close();
    const o = oide();
    await o.becomes(p!, 'ready');
    await o.choose('syncProject', p!);
    await vi.waitFor(() => expect(o.projectStatus.get(p!.id)?.detail).toMatch(/Last sync: .*\n2 files, 3 symbols\.\nDatabase: none; the index is on this computer only\./), soon);
    expect(await o.choose('projectStatus', p!)).toEqual({ openSettings: true });
  });
});

describe('spannercg command line', () => {
  it('runs a program with fixed arguments and no shell', () => {
    expect(programCommand('/usr/local/bin/spannercg', ['index'], 'linux')).toEqual({ file: '/usr/local/bin/spannercg', args: ['index'], verbatim: false });
    expect(programCommand('C:\\tools\\spannercg.exe', ['index'], 'win32')).toEqual({ file: 'C:\\tools\\spannercg.exe', args: ['index'], verbatim: false });
  });

  it('runs an npm .cmd shim through cmd.exe with only the quoted shim path and the fixed arguments', () => {
    const shim = 'C:\\Users\\me\\AppData\\Roaming\\npm\\spannercg.cmd';
    expect(programCommand(shim, ['index'], 'win32', { ComSpec: 'C:\\Windows\\system32\\cmd.exe' })).toEqual({
      file: 'C:\\Windows\\system32\\cmd.exe',
      args: ['/d', '/s', '/c', `""${shim}" index"`],
      verbatim: true,
    });
    expect(() => programCommand('C:\\x\\a&calc.cmd', ['index'], 'win32', {})).toThrow(/cannot run safely/);
    expect(() => programCommand('C:\\x\\%PATH%.cmd', ['index'], 'win32', {})).toThrow(/cannot run safely/);
    for (const arg of ['x&calc', 'a b', '%PATH%', '"', 'x|y', 'x\ny', '']) expect(() => programCommand(shim, ['drop-repo', arg, '--yes'], 'win32', {})).toThrow(/cannot pass this argument safely/);
    expect(programCommand(shim, ['drop-repo', 'acme/billing-1.0', '--yes'], 'win32', {}).verbatim).toBe(true);
  });

  it('finds a Windows shim on PATH by PATHEXT, and leaves paths alone', () => {
    const bin = tmp('path');
    writeFileSync(path.join(bin, 'spannercg.cmd'), '@echo off\r\n');
    expect(resolveBinary('spannercg', { PATH: bin, PATHEXT: '.COM;.EXE;.CMD' }, 'win32')).toBe(path.join(bin, 'spannercg.cmd'));
    expect(resolveBinary('spannercg', { PATH: '' }, 'win32')).toBe('spannercg');
    expect(resolveBinary('spannercg', { PATH: bin }, 'linux')).toBe('spannercg');
    expect(resolveBinary('/opt/spannercg', { PATH: bin }, 'win32')).toBe('/opt/spannercg');
  });
});
