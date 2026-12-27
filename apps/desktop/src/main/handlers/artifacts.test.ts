import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { AgentSummary } from '@oide/protocol';
import { ArtifactStore, openStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { IpcError, IpcRouter, type CommandFailure } from '../ipc/router.js';
import { AllowedRoots } from '../security/roots.js';
import { PreviewDrafts, previewUrlOf, resolveArtifactRequest } from '../services/artifact-preview.js';
import type { Services } from '../services/index.js';
import { registerArtifactHandlers } from './artifacts.js';

const dirs: string[] = [];
const tempDir = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const invokeMeta = { senderId: 1, frameUrl: 'file:///app/index.html' };

/** artifacts.move through the real router and ArtifactStore; the other services are the parts it uses. */
function setup() {
  const db = openStore(':memory:');
  const repo = tempDir('oide-move-repo-');
  const appData = tempDir('oide-move-appdata-');
  const project = db.projects.open(repo, { name: 'oide' });
  const emitted: Array<{ id?: string; change?: string }> = [];
  const artifacts = new ArtifactStore({ db: db.database, appDataDir: appData, projectPath: (id) => db.projects.pathOf(id), onChange: (id, info) => emitted.push({ ...(id ? { id } : {}), ...(info?.change ? { change: info.change } : {}) }) });
  const agents: AgentSummary[] = [];
  const forgotten: string[] = [];
  const previewDrafts = new PreviewDrafts();
  const videoStarts: unknown[][] = [];
  const s = {
    store: db,
    artifacts,
    previewDrafts,
    platform: {},
    videoExport: {
      start: async (...args: unknown[]) => {
        videoStarts.push(args);
        return { status: 'cancelled' };
      },
    },
    thumbnails: { forget: async (id: string) => void forgotten.push(id) },
    agents: { list: () => agents },
    projects: {
      get: (id: string) => db.projects.get(id),
      require: (id: string) => {
        const p = db.projects.get(id);
        if (!p) throw new IpcError(`Unknown project ${id}`, 'not_found');
        return p;
      },
    },
  } as unknown as Services;
  const roots = new AllowedRoots();
  const sent: Array<{ event: string; payload: unknown }> = [];
  const ctx = { roots, log: { debug() {}, warn() {}, error() {} }, emit: (event: string, payload: unknown) => void sent.push({ event, payload }) } as unknown as MainContext;
  const failures: Array<{ command: string } & CommandFailure> = [];
  const router = new IpcRouter({ observeFailure: (command, f) => failures.push({ command, ...f }) });
  registerArtifactHandlers(router, s, ctx);
  const call = (command: string, input: unknown) => router.dispatch({ command, input }, invokeMeta);
  return { db, repo, appData, project, artifacts, agents, previewDrafts, forgotten, roots, emitted, sent, failures, call, videoStarts, repoRoot: join(repo, '.oide', 'artifacts') };
}

const agent = (over: Partial<AgentSummary>): AgentSummary => ({ id: 'agt-1', title: 'Design helper', status: 'ready-for-review', ...over }) as AgentSummary;

describe('artifacts.importFiles with files the page sent (web mode)', () => {
  const b64 = (s: string) => Buffer.from(s).toString('base64');
  const leftovers = () => readdirSync(tmpdir()).filter((n) => n.startsWith('oide-upload-')).length;

  it('makes the artifact from their names and content, and keeps no temporary file', async () => {
    const { artifacts, call } = setup();
    const before = leftovers();
    const one = await call('artifacts.importFiles', { uploads: [{ name: 'My ideas.md', dataBase64: b64('# Ideas') }] });
    expect(one).toMatchObject({ ok: true, value: { kind: 'doc', title: 'My ideas', location: 'app-data' } });
    const site = await call('artifacts.importFiles', { title: 'Site', uploads: [{ name: 'index.html', dataBase64: b64('<!doctype html><p>hi</p>') }, { name: 'site.css', dataBase64: b64('p{}') }] });
    expect(site).toMatchObject({ ok: true, value: { kind: 'design', entry: 'index.html', fileCount: 2 } });
    expect(await artifacts.readFile((site as { value: { id: string } }).value.id, 'site.css')).toMatchObject({ data: 'p{}' });
    expect(leftovers()).toBe(before);
  });

  it('refuses paths, reserved and repeated names, files over 10 MB, a folder beside them, and what no artifact opens', async () => {
    const { artifacts, call, failures } = setup();
    const refused = async (input: object) => expect(await call('artifacts.importFiles', input)).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    for (const name of ['../x.md', 'a/b.md', '/etc/x.md', 'C:\\x.md', 'artifact.json', '']) await refused({ uploads: [{ name, dataBase64: b64('# x') }] });
    await refused({ uploads: [{ name: 'a.md', dataBase64: b64('x') }, { name: 'A.md', dataBase64: b64('y') }] });
    await refused({ uploads: [{ name: 'a.md', dataBase64: 'not base64!' }] });
    await refused({ uploads: [{ name: 'a.md', dataBase64: Buffer.alloc(10 * 1024 * 1024 + 3, 'a').toString('base64') }] });
    await refused({ folderPath: '/x', uploads: [{ name: 'a.md', dataBase64: b64('x') }] });
    await refused({ uploads: [] });
    await refused({ uploads: [{ name: 'tool.bin', dataBase64: b64('\u0000') }] });
    expect(failures.at(-1)).toMatchObject({ reason: 'wrong_kind' });
    expect(await artifacts.list({})).toEqual([]);
  });
});

describe('artifacts.move', () => {
  it('moves a Personal artifact into the repository: the meta says repo, its folder is a root, and files and previews read the new folder', async () => {
    const { artifacts, project, call, roots, repoRoot, previewDrafts, forgotten, emitted } = setup();
    const art = await artifacts.create({ title: 'Landing page', kind: 'design', content: '<!doctype html><title>v1</title>' });
    expect(art.location).toBe('app-data');
    await artifacts.writeFiles(art.id, { files: [{ path: 'site.css', encoding: 'utf8', data: 'body{color:red}' }], author: 'user' });
    await previewDrafts.set(artifacts, art.id, 'index.html', '<!doctype html><title>draft</title>');
    expect(previewDrafts.has(art.id)).toBe(true);

    const res = await call('artifacts.move', { id: art.id, location: 'repo', projectId: project.id });
    expect(res).toMatchObject({ ok: true, value: { id: art.id, location: 'repo', projectId: project.id } });
    expect(roots.list('artifact')).toContain(repoRoot);
    expect(emitted.at(-1)).toEqual({ id: art.id, change: 'moved' });
    // Nothing is served from the old folder: drafts dropped, the snapshot taken again.
    expect(previewDrafts.has(art.id)).toBe(false);
    expect(forgotten).toEqual([art.id]);

    const files = await call('artifacts.files', { id: art.id });
    expect(files).toMatchObject({ ok: true, value: expect.arrayContaining([expect.objectContaining({ path: 'index.html' }), expect.objectContaining({ path: 'site.css' })]) });
    const meta = artifacts.metaOf(art.id);
    // The preview scheme: the page from the moved files, an asset straight from the new folder.
    const page = await resolveArtifactRequest(artifacts, previewUrlOf(meta), undefined, previewDrafts);
    expect(page && 'body' in page ? page.body : '').toMatch(/<title[^>]*>v1<\/title>/);
    const css = await resolveArtifactRequest(artifacts, new URL('site.css', previewUrlOf(meta)).href, undefined, previewDrafts);
    expect(css && 'file' in css ? realpathSync(css.file) : '').toBe(realpathSync(join(repoRoot, meta.slug, 'site.css')));
    expect(existsSync(join(repoRoot, meta.slug, 'index.html'))).toBe(true);
    expect(await call('artifacts.readFile', { id: art.id, path: 'index.html' })).toMatchObject({ ok: true, value: { encoding: 'utf8', data: '<!doctype html><title>v1</title>' } });

    // And back to Personal, keeping the project it came from.
    expect(await call('artifacts.move', { id: art.id, location: 'app-data' })).toMatchObject({ ok: true, value: { location: 'app-data', projectId: project.id } });
  });

  it('refuses with busy while a retrieval runs, and nothing moves', async () => {
    const { artifacts, project, call, failures } = setup();
    const art = await artifacts.create({ title: 'Linked', kind: 'design', content: '<p>x</p>' });
    await artifacts.setRetrieval(art.id, { status: 'retrieving', trigger: 'update', startedAt: Date.now() });
    expect(await call('artifacts.move', { id: art.id, location: 'repo', projectId: project.id })).toMatchObject({ ok: false, error: { code: 'busy', message: expect.stringMatching(/once the retrieval ends/) } });
    expect(artifacts.metaOf(art.id).location).toBe('app-data');
    expect(failures.at(-1)).toMatchObject({ command: 'artifacts.move', code: 'busy', reason: 'busy_retrieval' });
  });

  it('refuses with busy while one of its agents is on a turn, naming it; an idle or archived one does not block', async () => {
    const { artifacts, agents, project, call, failures } = setup();
    const art = await artifacts.create({ title: 'Doc', kind: 'doc', content: '# Doc' });
    agents.push(agent({ id: 'agt-other', status: 'running', artifactId: 'art-elsewhere' }), agent({ id: 'agt-old', status: 'running', artifactId: art.id, archived: { at: 1, reason: 'archived-by-user' } as AgentSummary['archived'] }));
    for (const status of ['queued', 'starting', 'running', 'needs-permission'] as const) {
      agents.push(agent({ status, artifactId: art.id }));
      const res = await call('artifacts.move', { id: art.id, location: 'repo', projectId: project.id });
      expect(res).toMatchObject({ ok: false, error: { code: 'busy', message: 'Design helper is still working on this artifact. Move it once its turn ends.' } });
      expect(artifacts.metaOf(art.id).location).toBe('app-data');
      agents.pop();
    }
    expect(failures.at(-1)).toMatchObject({ reason: 'busy_agent' });
    agents.push(agent({ status: 'ready-for-review', artifactId: art.id }));
    expect(await call('artifacts.move', { id: art.id, location: 'repo', projectId: project.id })).toMatchObject({ ok: true, value: { location: 'repo' } });
  });

  it('needs a project for the repository, and refuses an unknown one', async () => {
    const { artifacts, call, failures } = setup();
    const art = await artifacts.create({ title: 'Loose', kind: 'doc', content: '# Loose' });
    expect(await call('artifacts.move', { id: art.id, location: 'repo' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(failures.at(-1)).toMatchObject({ reason: 'needs_project' });
    expect(await call('artifacts.move', { id: art.id, location: 'repo', projectId: 'nope' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(failures.at(-1)).toMatchObject({ reason: 'unknown_project' });
    expect(artifacts.metaOf(art.id).location).toBe('app-data');
    // Already where it is: the store's reason goes to the observer.
    expect(await call('artifacts.move', { id: art.id, location: 'app-data' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(failures.at(-1)).toMatchObject({ reason: 'same_location' });
    expect(await call('artifacts.move', { id: 'art-missing', location: 'app-data' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('refuses invalid input in the schema: a bad location or extra fields', async () => {
    const { artifacts, project, call } = setup();
    const art = await artifacts.create({ title: 'X', kind: 'doc', content: '# X' });
    expect(await call('artifacts.move', { id: art.id, location: 'cloud' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call('artifacts.move', { id: art.id, location: 'repo', projectId: project.id, path: 'C:\\elsewhere' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(artifacts.metaOf(art.id).location).toBe('app-data');
  });
});

describe('artifacts.exportVideo', () => {
  const options = { goal: 'Show the features', durationSec: 30, voice: null, aspect: '16:9' };

  it('hands the chosen project to the service: a Personal design answers needs_project with it', async () => {
    const { project, call, videoStarts } = setup();
    expect(await call('artifacts.exportVideo', { id: 'art-1', options })).toMatchObject({ ok: true, value: { status: 'cancelled' } });
    expect(await call('artifacts.exportVideo', { id: 'art-1', options, projectId: project.id })).toMatchObject({ ok: true, value: { status: 'cancelled' } });
    expect(videoStarts).toEqual([
      ['art-1', options, undefined],
      ['art-1', options, project.id],
    ]);
  });

  it('never takes a path', async () => {
    const { call, videoStarts } = setup();
    expect(await call('artifacts.exportVideo', { id: 'art-1', options, path: '/tmp/out' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(videoStarts).toEqual([]);
  });
});

describe('artifact folders (ADR 0053)', () => {
  const folderEvents = (sent: Array<{ event: string; payload: unknown }>) => sent.filter((e) => e.event === 'artifacts.changed' && (e.payload as { change?: string }).change === 'folders');

  it('creates, nests, renames, moves and lists folders, sending artifacts.changed { change: folders } for each change', async () => {
    const { call, sent } = setup();
    const specs = await call('artifacts.folderCreate', { name: ' Specs ' });
    expect(specs).toMatchObject({ ok: true, value: { name: 'Specs' } });
    const specsId = (specs as { value: { id: string } }).value.id;
    const ui = await call('artifacts.folderCreate', { name: 'UI', parentId: specsId });
    expect(ui).toMatchObject({ ok: true, value: { name: 'UI', parentId: specsId } });
    const uiId = (ui as { value: { id: string } }).value.id;
    expect(await call('artifacts.folderCreate', { name: 'specs' })).toMatchObject({ ok: true, value: { name: 'specs 2' } });
    expect(await call('artifacts.folderRename', { id: uiId, name: 'Screens' })).toMatchObject({ ok: true, value: { id: uiId, name: 'Screens' } });
    expect(await call('artifacts.folderMove', { id: uiId, parentId: null })).toMatchObject({ ok: true, value: { id: uiId } });
    const list = await call('artifacts.folders', {});
    expect(list).toMatchObject({ ok: true, value: { placement: {} } });
    expect((list as { value: { folders: Array<{ name: string; parentId?: string }> } }).value.folders.map((f) => [f.name, f.parentId])).toEqual([
      ['Screens', undefined],
      ['Specs', undefined],
      ['specs 2', undefined],
    ]);
    expect(folderEvents(sent)).toHaveLength(5);
    expect(folderEvents(sent)[0]).toEqual({ event: 'artifacts.changed', payload: { change: 'folders' } });
  });

  it('refuses bad input in the schema, a taken name, a cycle and an unknown folder, sending no change', async () => {
    const { call, sent, failures } = setup();
    expect(await call('artifacts.folderCreate', { name: '   ' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call('artifacts.folderCreate', { name: 'x'.repeat(101) })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call('artifacts.folderCreate', { name: 'A', path: '/etc' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call('artifacts.folderCreate', { name: 'A', parentId: 'nope' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const before = folderEvents(sent).length;
    expect(before).toBe(0);
    const a = (await call('artifacts.folderCreate', { name: 'A' })) as { value: { id: string } };
    const b = (await call('artifacts.folderCreate', { name: 'B', parentId: a.value.id })) as { value: { id: string } };
    await call('artifacts.folderCreate', { name: 'C' });
    expect(await call('artifacts.folderRename', { id: b.value.id, name: 'b' })).toMatchObject({ ok: true });
    expect(await call('artifacts.folderRename', { id: a.value.id, name: 'c' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(failures.at(-1)).toMatchObject({ command: 'artifacts.folderRename', reason: 'name_taken' });
    expect(await call('artifacts.folderMove', { id: a.value.id, parentId: b.value.id })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(failures.at(-1)).toMatchObject({ reason: 'cycle' });
    expect(await call('artifacts.folderMove', { id: a.value.id })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call('artifacts.folderRename', { id: 'nope', name: 'x' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await call('artifacts.folderDelete', { id: 'nope' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    // Three creates and one rename went through; nothing refused sent a change.
    expect(folderEvents(sent)).toHaveLength(4);
  });

  it('files artifacts and back to the root; unknown artifact ids are refused with invalid_input and nothing is filed', async () => {
    const { artifacts, call, sent } = setup();
    const one = await artifacts.create({ title: 'One', kind: 'doc', content: '# One' });
    const two = await artifacts.create({ title: 'Two', kind: 'design', content: '<p>2</p>' });
    const folder = (await call('artifacts.folderCreate', { name: 'Specs' })) as { value: { id: string } };
    expect(await call('artifacts.place', { ids: [one.id, two.id], folderId: folder.value.id, via: 'drag' })).toEqual({ ok: true, value: { ok: true } });
    expect(await call('artifacts.folders', {})).toMatchObject({ ok: true, value: { placement: { [one.id]: folder.value.id, [two.id]: folder.value.id } } });
    expect(await call('artifacts.place', { ids: [one.id], folderId: null, via: 'menu' })).toMatchObject({ ok: true });
    expect(await call('artifacts.folders', {})).toMatchObject({ ok: true, value: { placement: { [two.id]: folder.value.id } } });
    const events = folderEvents(sent).length;
    expect(await call('artifacts.place', { ids: [one.id, 'art-ghost'], folderId: folder.value.id })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call('artifacts.place', { ids: [], folderId: folder.value.id })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call('artifacts.place', { ids: Array.from({ length: 501 }, (_, i) => `a${i}`), folderId: null })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call('artifacts.place', { ids: [one.id], folderId: folder.value.id, via: 'keyboard' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await call('artifacts.place', { ids: [one.id], folderId: 'nope' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(folderEvents(sent)).toHaveLength(events);
    expect(await call('artifacts.folders', {})).toMatchObject({ ok: true, value: { placement: { [two.id]: folder.value.id } } });
  });

  /** Clients › Acme › Q4, Clients › Old: Personal and repo artifacts of two projects, and one outside the folder. */
  async function tree(t: ReturnType<typeof setup>) {
    const { artifacts, db, project, call } = t;
    const other = db.projects.open(tempDir('oide-folder-other-'), { name: 'other' });
    const id = async (name: string, parentId?: string) => ((await call('artifacts.folderCreate', { name, ...(parentId ? { parentId } : {}) })) as { value: { id: string } }).value.id;
    const clients = await id('Clients');
    const acme = await id('Acme', clients);
    const q4 = await id('Q4', acme);
    const old = await id('Old', clients);
    const keep = await id('Keep');
    const personal = await artifacts.create({ title: 'Personal notes', kind: 'doc', content: '# Notes' });
    const repoA = await artifacts.create({ title: 'Acme spec', kind: 'doc', content: '# Spec', location: 'repo', projectId: project.id });
    const repoB = await artifacts.create({ title: 'Q4 design', kind: 'design', content: '<p>q4</p>', location: 'repo', projectId: other.id });
    const outside = await artifacts.create({ title: 'Outside', kind: 'doc', content: '# Out' });
    await call('artifacts.place', { ids: [personal.id], folderId: clients });
    await call('artifacts.place', { ids: [repoA.id], folderId: acme });
    await call('artifacts.place', { ids: [repoB.id], folderId: q4 });
    await call('artifacts.place', { ids: [outside.id], folderId: keep });
    const dirOf = (m: { location: string; projectId?: string; slug: string }) =>
      m.location === 'repo' ? join(db.projects.pathOf(m.projectId!)!, '.oide', 'artifacts', m.slug) : join(t.appData, 'artifacts', m.slug);
    return { other, clients, acme, q4, old, keep, personal, repoA, repoB, outside, dirOf };
  }
  const pin = { id: 'p1', n: 1, text: 'Hero', comment: 'Bigger', checked: false };

  it('folderContents counts the whole subtree in every project, the repo artifacts, the first titles and the busy ones', async () => {
    const t = setup();
    const f = await tree(t);
    expect(await t.call('artifacts.folderContents', { id: f.clients })).toEqual({
      ok: true,
      value: { artifacts: 3, folders: 3, repoArtifacts: 2, titles: ['Acme spec', 'Personal notes', 'Q4 design'], busy: [] },
    });
    expect(await t.call('artifacts.folderContents', { id: f.old })).toEqual({ ok: true, value: { artifacts: 0, folders: 0, repoArtifacts: 0, titles: [], busy: [] } });
    // A screen filtered to one project still counts the other project's artifacts: the count does not take a project.
    expect(await t.call('artifacts.folderContents', { id: f.acme, projectId: t.project.id })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    t.agents.push(agent({ status: 'running', artifactId: f.repoB.id }));
    await t.artifacts.setRetrieval(f.personal.id, { status: 'retrieving', trigger: 'update', startedAt: Date.now() });
    expect(await t.call('artifacts.folderContents', { id: f.clients })).toMatchObject({
      ok: true,
      value: {
        busy: [
          { id: f.personal.id, title: 'Personal notes', reason: 'being retrieved' },
          { id: f.repoB.id, title: 'Q4 design', reason: 'Design helper is working on it' },
        ],
      },
    });
    // Only the first 10 titles.
    for (let i = 0; i < 11; i++) {
      const m = await t.artifacts.create({ title: `Note ${String(i).padStart(2, '0')}`, kind: 'doc', content: '# n' });
      await t.call('artifacts.place', { ids: [m.id], folderId: f.old });
    }
    const many = (await t.call('artifacts.folderContents', { id: f.old })) as { value: { artifacts: number; titles: string[] } };
    expect(many.value.artifacts).toBe(11);
    expect(many.value.titles).toHaveLength(10);
    expect(await t.call('artifacts.folderContents', { id: 'nope' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('deletes a nested folder with its Personal and repo artifacts of two projects and all its subfolders', async () => {
    const t = setup();
    const f = await tree(t);
    await t.call('artifacts.setPins', { id: f.repoA.id, pins: [pin] });
    await t.call('artifacts.setPins', { id: f.personal.id, pins: [pin] });
    const dirs = [f.personal, f.repoA, f.repoB].map((m) => f.dirOf(t.artifacts.metaOf(m.id)));
    for (const d of dirs) expect(existsSync(join(d, 'artifact.json'))).toBe(true);
    t.sent.length = 0;
    t.emitted.length = 0;

    expect(await t.call('artifacts.folderDelete', { id: f.clients })).toEqual({ ok: true, value: { deletedArtifacts: 3, deletedFolders: 4, failed: [] } });
    // The artifact folders are gone from Personal and from both repositories (the removal waits in Source Control).
    for (const d of dirs) expect(existsSync(d)).toBe(false);
    expect((await t.artifacts.list()).map((m) => m.id)).toEqual([f.outside.id]);
    // Their pins went with them.
    for (const m of [f.repoA, f.personal]) expect(t.db.artifactPins.get(m.id)).toEqual([]);
    const list = (await t.call('artifacts.folders', {})) as { value: { folders: Array<{ id: string }>; placement: Record<string, string> } };
    expect(list.value.folders.map((x) => x.id)).toEqual([f.keep]);
    expect(list.value.placement).toEqual({ [f.outside.id]: f.keep });
    // `deleted` per artifact (the store's onChange), `folders` once.
    expect(t.emitted.filter((e) => e.change === 'deleted').map((e) => e.id).sort()).toEqual([f.personal.id, f.repoA.id, f.repoB.id].sort());
    expect(folderEvents(t.sent)).toHaveLength(1);
  });

  it('one busy artifact refuses the whole delete with busy, and nothing is deleted', async () => {
    const t = setup();
    const f = await tree(t);
    t.agents.push(agent({ status: 'needs-permission', artifactId: f.repoB.id }));
    t.sent.length = 0;
    expect(await t.call('artifacts.folderDelete', { id: f.clients })).toMatchObject({ ok: false, error: { code: 'busy', message: expect.stringMatching(/^Nothing was deleted: Q4 design is busy \(Design helper is working on it\)/) } });
    expect(t.failures.at(-1)).toMatchObject({ command: 'artifacts.folderDelete', code: 'busy', reason: 'busy_agent' });
    expect((await t.artifacts.list()).length).toBe(4);
    expect(((await t.call('artifacts.folders', {})) as { value: { folders: unknown[] } }).value.folders).toHaveLength(5);
    expect(t.sent).toEqual([]);
    // A retrieval refuses it too.
    t.agents.pop();
    await t.artifacts.setRetrieval(f.personal.id, { status: 'retrieving', trigger: 'update', startedAt: Date.now() });
    expect(await t.call('artifacts.folderDelete', { id: f.clients })).toMatchObject({ ok: false, error: { code: 'busy' } });
    expect(t.failures.at(-1)).toMatchObject({ reason: 'busy_retrieval' });
    expect((await t.artifacts.list()).length).toBe(4);
  });

  it('an artifact that fails to delete is reported in failed and keeps its folder and the folders above it', async () => {
    const t = setup();
    const f = await tree(t);
    const real = t.artifacts.delete.bind(t.artifacts);
    vi.spyOn(t.artifacts, 'delete').mockImplementation(async (id: string) => {
      if (id === f.repoA.id) throw new Error('EBUSY: resource busy or locked');
      return real(id);
    });
    const res = await t.call('artifacts.folderDelete', { id: f.clients });
    // Q4 and Old go; Acme holds the failed artifact, so Acme and Clients stay.
    expect(res).toEqual({ ok: true, value: { deletedArtifacts: 2, deletedFolders: 2, failed: [{ id: f.repoA.id, title: 'Acme spec', reason: 'EBUSY: resource busy or locked' }] } });
    expect((await t.artifacts.list()).map((m) => m.id).sort()).toEqual([f.repoA.id, f.outside.id].sort());
    const list = (await t.call('artifacts.folders', {})) as { value: { folders: Array<{ id: string }>; placement: Record<string, string> } };
    expect(list.value.folders.map((x) => x.id).sort()).toEqual([f.clients, f.acme, f.keep].sort());
    expect(list.value.placement).toEqual({ [f.repoA.id]: f.acme, [f.outside.id]: f.keep });
  });

  it('an empty folder is deleted with its empty subfolders', async () => {
    const t = setup();
    const f = await tree(t);
    expect(await t.call('artifacts.folderDelete', { id: f.old })).toEqual({ ok: true, value: { deletedArtifacts: 0, deletedFolders: 1, failed: [] } });
    expect((await t.artifacts.list()).length).toBe(4);
  });

  it('a filed artifact moved to the repository keeps its folder, and artifact.json holds no folder field', async () => {
    const { artifacts, project, call, repoRoot } = setup();
    const art = await artifacts.create({ title: 'Spec', kind: 'doc', content: '# Spec' });
    const folder = (await call('artifacts.folderCreate', { name: 'Specs' })) as { value: { id: string } };
    await call('artifacts.place', { ids: [art.id], folderId: folder.value.id, via: 'menu' });
    expect(await call('artifacts.rename', { id: art.id, title: 'Spec v2' })).toMatchObject({ ok: true });
    const moved = await call('artifacts.move', { id: art.id, location: 'repo', projectId: project.id });
    expect(moved).toMatchObject({ ok: true, value: { location: 'repo' } });
    const slug = (moved as { value: { slug: string } }).value.slug;
    const json = readFileSync(join(repoRoot, slug, 'artifact.json'), 'utf8');
    expect(Object.keys(JSON.parse(json) as object)).not.toContain('folder');
    expect(json).not.toMatch(/folder/i);
    expect(await call('artifacts.folders', {})).toMatchObject({ ok: true, value: { placement: { [art.id]: folder.value.id } } });
  });
});

describe('artifacts.triageProposed (Start triage, ADR 0057 amendment 2026-12-21)', () => {
  function triageRouter() {
    const calls: unknown[] = [];
    const s = {
      store: openStore(':memory:'),
      artifactAgents: {
        triageProposed: async (input: unknown) => {
          calls.push(input);
          return agent({ id: 'triage-p', projectId: 'p1', title: 'Triage: 2 proposed cards', status: 'starting', mode: 'auto', model: 'sonnet', createdAt: 1, updatedAt: 1, boardTriage: true, artifactId: 'board-1' });
        },
      },
    } as unknown as Services;
    const ctx = { roots: new AllowedRoots(), log: { debug() {}, warn() {}, error() {} }, emit() {} } as unknown as MainContext;
    const router = new IpcRouter();
    registerArtifactHandlers(router, s, ctx);
    return { calls, call: (input: unknown) => router.dispatch({ command: 'artifacts.triageProposed', input }, invokeMeta) };
  }

  it('hands the board and the project to the service and returns the agent', async () => {
    const { calls, call } = triageRouter();
    expect(await call({ id: 'board-1' })).toMatchObject({ ok: true, value: { id: 'triage-p', boardTriage: true } });
    expect(await call({ id: 'board-1', projectId: 'p1' })).toMatchObject({ ok: true });
    expect(calls).toEqual([{ id: 'board-1' }, { id: 'board-1', projectId: 'p1' }]);
  });

  it('rejects malformed input in main before the service: no id, a bad id, extra fields (no card ids from the window)', async () => {
    const { calls, call } = triageRouter();
    for (const bad of [undefined, {}, { id: '' }, { id: 42 }, { id: 'board-1', projectId: 7 }, { id: 'board-1', cardIds: ['c_a'] }, { id: 'board-1', mode: 'bypassPermissions' }]) {
      expect(await call(bad), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    }
    expect(calls).toEqual([]);
  });
});

describe('user-only commands', () => {
  it('no MCP tool or extension API names artifacts.triageProposed', async () => {
    const { readdirSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const root = fileURLToPath(new URL('../../../../../packages/', import.meta.url));
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : files(join(dir, e.name))) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
    for (const pkg of ['mcp-server/src', 'extension-api/src', 'extension-host/src']) {
      for (const f of files(join(root, pkg))) expect(readFileSync(f, 'utf8'), f).not.toContain('triageProposed');
    }
  });
});
