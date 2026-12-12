import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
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
  const ctx = { roots, log: { debug() {}, warn() {}, error() {} }, emit() {} } as unknown as MainContext;
  const failures: Array<{ command: string } & CommandFailure> = [];
  const router = new IpcRouter({ observeFailure: (command, f) => failures.push({ command, ...f }) });
  registerArtifactHandlers(router, s, ctx);
  const call = (command: string, input: unknown) => router.dispatch({ command, input }, invokeMeta);
  return { db, repo, appData, project, artifacts, agents, previewDrafts, forgotten, roots, emitted, failures, call, videoStarts, repoRoot: join(repo, '.oide', 'artifacts') };
}

const agent = (over: Partial<AgentSummary>): AgentSummary => ({ id: 'agt-1', title: 'Design helper', status: 'ready-for-review', ...over }) as AgentSummary;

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
