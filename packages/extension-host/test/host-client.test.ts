import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { ExtensionHostClient, nodeFork, type HostExtension, type HostServices, type HostStateChange } from '../src/host-client.js';
import { loadManifest } from '../src/manifest.js';
import { createHostServices } from '../src/services.js';
import { recordFromLoaded } from '../src/registry.js';
import { memorySecrets, tempDir } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const loaded = loadManifest(path.join(here, 'fixtures', 'ext-sample'));
const storage = tempDir('oide-ext-storage-');
afterAll(() => storage.cleanup());
const ext: HostExtension = {
  name: loaded.manifest.name,
  version: loaded.manifest.version,
  dir: loaded.dir,
  storagePath: path.join(storage.dir, 'sample'),
  main: loaded.main as string,
  activation: loaded.activation,
  panelIds: loaded.panels.map((p) => p.id),
  commandIds: loaded.manifest.oide.contributes.commands.map((c) => c.id),
};

function services(over: Partial<HostServices> = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const s: HostServices = {
    settingsGet: (e, key) => {
      calls.push(`get ${e} ${key}`);
      return key === 'sample.token' ? 'from-keychain' : undefined;
    },
    settingsSet: () => undefined,
    listAgents: (e) => {
      calls.push(`list ${e}`);
      return [{ id: 'a1', projectId: 'p1', title: 't', status: 'running', model: 'm' }];
    },
    listProjects: () => [],
    postMessage: (e, agentId, text) => {
      calls.push(`post ${e} ${agentId} ${text}`);
    },
    openPanel: (e, id, o) => {
      calls.push(`panel ${e} ${id} ${o.agentId ?? ''}`);
    },
    postPanelMessage: () => undefined,
    readArtifact: (_e, id) => ({ id, title: 'x', kind: 'doc', content: '' }),
    setStatus: () => undefined,
    clearStatus: () => undefined,
    canSeeProject: (_e, p) => p === 'p1',
    log: (_e, level, m) => logs.push(`${level}: ${m}`),
    ...over,
  };
  return { s, calls, logs };
}

let clients: ExtensionHostClient[] = [];
afterEach(async () => {
  await Promise.all(clients.map((c) => c.dispose()));
  clients = [];
});

function client(s: HostServices, backoff = { initialMs: 50, maxMs: 200, maxRestarts: 3 }) {
  const c = new ExtensionHostClient({ fork: nodeFork(), services: s, backoff, timeoutMs: 10_000 });
  c.setExtensions([ext]);
  clients.push(c);
  return c;
}

const waitFor = async (cond: () => boolean, ms = 8000) => {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('ExtensionHostClient (child_process.fork)', () => {
  it('activates on startup and round-trips a command through the extension API', async () => {
    const { s, calls, logs } = services();
    const c = client(s);
    await c.activate('onStartup');
    expect(c.state(ext.name)).toBe('running');
    const r = await c.runCommand('sample.echo', [1, 'two']);
    expect(r).toEqual({ args: [1, 'two'], token: 'from-keychain', agents: ['a1'], ext: '@oide-test/sample' });
    expect(calls).toContain('get @oide-test/sample sample.token');
    await waitFor(() => logs.some((l) => l.includes('activated by onStartup')));
  });

  it('passes ctx.status calls on as they are, for main to check', async () => {
    const seen: unknown[] = [];
    const { s } = services({ setStatus: (e, status) => void seen.push([e, status]), clearStatus: (e, projectId) => void seen.push([e, projectId]) });
    const c = client(s);
    await c.runCommand('sample.status', ['p1']);
    expect(seen).toEqual([
      [ext.name, { projectId: 'p1', state: 'working', text: 'Indexing', progress: 0.4, actions: [{ command: 'sample.echo', title: 'Echo' }] }],
      [ext.name, 'p1'],
      [ext.name, undefined],
    ]);
  });

  it('activates lazily on onCommand and checks panel ids', async () => {
    const { s, calls } = services();
    const c = client(s);
    expect(c.state(ext.name)).toBe('stopped');
    expect(await c.runCommand('sample.lazy')).toBe('opened');
    expect(calls).toContain('panel @oide-test/sample sample.panel a1');
    await expect(c.runCommand('nobody.has.this')).rejects.toThrow(/No extension/);
  });

  it('forwards agent events only for projects the extension can see', async () => {
    const { s, calls } = services();
    const c = client(s);
    await c.activate('onStartup');
    await new Promise((r) => setTimeout(r, 100)); // let the extension subscribe
    await c.dispatchAgentEvent({ agentId: 'a2', type: 'ping', seq: 1, ts: 0 }, 'p2');
    await c.dispatchAgentEvent({ agentId: 'a1', type: 'ping', seq: 2, ts: 0 }, 'p1');
    await waitFor(() => calls.some((x) => x.startsWith('post ')));
    expect(calls.filter((x) => x.startsWith('post '))).toEqual(['post @oide-test/sample a1 pong 1']);
  });

  it('restarts a crashed host with backoff and marks its panels reloading', async () => {
    const { s } = services();
    const c = client(s);
    const states: HostStateChange[] = [];
    c.onState((x) => states.push(x));
    await c.activate('onStartup');
    expect(await c.runCommand('sample.crash')).toBe('bye');
    await waitFor(() => states.some((x) => x.state === 'reloading'));
    const reloading = states.find((x) => x.state === 'reloading');
    expect(reloading?.panelIds).toEqual(['sample.panel']);
    await waitFor(() => c.state(ext.name) === 'running');
    expect(await c.runCommand('sample.echo')).toMatchObject({ args: [] });
  });

  it('gives up after too many crashes', async () => {
    const { s } = services();
    const c = client(s, { initialMs: 10, maxMs: 20, maxRestarts: 1 });
    const states: string[] = [];
    c.onState((x) => states.push(x.state));
    await c.activate('onStartup');
    await c.runCommand('sample.crash');
    await waitFor(() => states.includes('reloading'));
    await waitFor(() => c.state(ext.name) === 'running');
    await c.runCommand('sample.crash');
    await waitFor(() => c.state(ext.name) === 'failed');
  });

  it('a command waiting on a crash restart fails (not hangs) when the extension is disabled meanwhile', async () => {
    const { s } = services();
    const c = client(s, { initialMs: 5000, maxMs: 5000, maxRestarts: 3 });
    await c.activate('onStartup');
    await c.runCommand('sample.crash');
    await waitFor(() => c.state(ext.name) === 'reloading');
    const waiting = c.runCommand('sample.echo');
    c.setExtensions([]);
    await expect(waiting).rejects.toThrow(/host stopped/);
  });

  it('restarts on demand (developer mode)', async () => {
    const { s, logs } = services();
    const c = client(s);
    await c.activate('onStartup');
    await c.restart(ext.name);
    expect(c.state(ext.name)).toBe('running');
    await waitFor(() => logs.filter((l) => l.includes('activated by')).length >= 2);
  });
});

describe('ctx.projects and storagePath', () => {
  const P = (id: string, trusted = true) => ({ id, name: id.toUpperCase(), path: `/code/${id}`, trusted });

  /** The sample extension over the real HostServices, with a project list and enable state the test changes. */
  function projectClient(on: string[], projects = [P('p1'), P('p2', false), P('off')]) {
    const seen: Array<{ kind: string; value: unknown }> = [];
    const record = recordFromLoaded(loaded, 'folder');
    const state = { on: new Set(on), projects };
    const s = createHostServices({
      extension: (name) => (name === record.name ? record : undefined),
      isEnabledFor: (_e, id) => state.on.has(id),
      settings: { get: () => undefined, set: () => undefined },
      secrets: memorySecrets(),
      listAgents: () => [],
      listProjects: () => state.projects,
      postMessage: () => undefined,
      openPanel: () => undefined,
      postPanelMessage: (_e, _p, data) => void seen.push(data as { kind: string; value: unknown }),
      readArtifact: (id) => ({ id, title: '', kind: 'doc', content: '' }),
      setStatus: () => undefined,
      clearStatus: () => undefined,
      log: () => undefined,
    });
    return { c: client(s), state, seen, of: (kind: string) => seen.filter((x) => x.kind === kind).map((x) => x.value) };
  }

  it('lists only the projects the extension is on for, and onChange gets the new list when one is added', async () => {
    const { c, state, of } = projectClient(['p1', 'p2', 'p3']);
    await c.activate('onStartup');
    expect(await c.runCommand('sample.projects')).toEqual([P('p1'), P('p2', false)]);
    await c.runCommand('sample.watch');

    state.projects = [...state.projects, P('p3')];
    await c.dispatchProjectsChanged();
    await waitFor(() => of('projects').length > 0);
    expect(of('projects')).toEqual([[P('p1'), P('p2', false), P('p3')]]);
  });

  it('says nothing when only a project where it is off changed', async () => {
    const { c, state, of } = projectClient(['p1']);
    await c.activate('onStartup');
    await c.runCommand('sample.watch');
    state.projects = [P('p1'), P('off'), P('other')];
    await c.dispatchProjectsChanged();
    state.on.delete('p1'); // turned off: the next list it gets is the first message
    await c.dispatchProjectsChanged();
    await waitFor(() => of('projects').length > 0);
    expect(of('projects')).toEqual([[]]);
  });

  it('forwards file changes only of projects it is on for', async () => {
    const { c, of } = projectClient(['p1']);
    await c.activate('onStartup');
    await c.runCommand('sample.watch');
    await c.dispatchFilesChanged({ projectId: 'off', paths: ['secret.ts'] });
    await c.dispatchFilesChanged({ projectId: 'p1', paths: ['src/a.ts'] });
    await c.dispatchFilesChanged({ projectId: 'p1', paths: null });
    await waitFor(() => of('files').length > 1);
    expect(of('files')).toEqual([
      { projectId: 'p1', paths: ['src/a.ts'] },
      { projectId: 'p1', paths: null },
    ]);
  });

  it('gives the extension a folder that exists and that it can write to', async () => {
    const { s } = services();
    const c = client(s);
    const storagePath = path.join(storage.dir, 'fresh', 'sample');
    c.setExtensions([{ ...ext, storagePath }]);
    expect(existsSync(storagePath)).toBe(false);
    const file = (await c.runCommand('sample.store', ['hello'])) as string;
    expect(path.dirname(file)).toBe(storagePath);
    expect(readFileSync(file, 'utf8')).toBe('hello');
  });

  it('activateStopped starts an extension once, also when it was turned off and on again while stopping', async () => {
    const { s, logs } = services();
    const c = client(s);
    const activations = () => logs.filter((l) => l.includes('activated by onStartup')).length;
    await Promise.all([c.activateStopped('onStartup'), c.activateStopped('onStartup')]);
    await c.activateStopped('onStartup');
    expect(c.state(ext.name)).toBe('running');
    await waitFor(() => activations() === 1);
    c.setExtensions([]);
    c.setExtensions([ext]);
    await c.activateStopped('onStartup');
    expect(c.state(ext.name)).toBe('running');
    await waitFor(() => activations() === 2);
    expect(await c.runCommand('sample.echo')).toMatchObject({ args: [] });
  });
});
