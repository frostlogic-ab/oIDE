import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentSpec, CustomServer, ExtensionManifest, InstalledExtension } from '@oide/protocol';
import { openStore, type SecretStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { ExtensionsService, runProjectMenuCommand, type ProjectMenuCommandDeps } from './extensions.js';
import type { Platform } from './platform.js';
import { ProjectsService } from './projects.js';

function ext(name: string, over: Partial<InstalledExtension> = {}): InstalledExtension {
  const manifest = ExtensionManifest.parse({
    name,
    version: '1.0.0',
    oide: {
      engine: '^1.0.0',
      displayName: 'Spanner',
      contributes: { commands: [{ id: 'spanner.setup', title: 'Set up spanner' }], menus: [{ command: 'spanner.setup', context: 'project' }] },
    },
  });
  return InstalledExtension.parse({ id: name, name, version: '1.0.0', displayName: 'Spanner', source: 'folder', path: `/x/${name}`, manifest, ...over });
}

function deps(extensions: InstalledExtension[], on: (e: InstalledExtension, projectId: string) => boolean) {
  const runCommand = vi.fn(async () => ({ message: 'Set up', url: 'https://example.dev' }));
  const report = vi.fn();
  const d: ProjectMenuCommandDeps = {
    extensions: () => extensions,
    isEnabledFor: async (e, id) => on(e, id),
    project: (id) => (id === 'p1' ? { id: 'p1', name: 'Shop', path: '/main/store/shop' } : id === 'p2' ? { id: 'p2', name: 'Other', path: '/main/store/other' } : undefined),
    host: { runCommand, commands: () => extensions.map((e) => ({ extension: e.name, commandId: 'spanner.setup' })) },
    report,
  };
  return { d, runCommand, report };
}

describe('extensions.runProjectCommand (runProjectMenuCommand)', () => {
  const spanner = ext('@acme/spanner');
  const onlyP1 = (_e: InstalledExtension, id: string) => id === 'p1';

  it('passes { projectId, projectPath, projectName } from main’s project list to the host when the extension is on', async () => {
    const { d, runCommand, report } = deps([spanner], onlyP1);
    await expect(runProjectMenuCommand(d, 'spanner.setup', 'p1')).resolves.toEqual({ message: 'Set up', url: 'https://example.dev' });
    expect(runCommand).toHaveBeenCalledWith('spanner.setup', [{ projectId: 'p1', projectPath: '/main/store/shop', projectName: 'Shop' }]);
    expect(report).toHaveBeenCalledWith({ builtin: false, outcome: 'ok' });
  });

  it('refuses a project where the extension is off, without running anything', async () => {
    const { d, runCommand, report } = deps([spanner], onlyP1);
    await expect(runProjectMenuCommand(d, 'spanner.setup', 'p2')).rejects.toMatchObject({ code: 'not_found' });
    expect(runCommand).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('refuses a command no extension put on the project menu, and an unknown project', async () => {
    const { d, runCommand } = deps([spanner], () => true);
    await expect(runProjectMenuCommand(d, 'spanner.other', 'p1')).rejects.toMatchObject({ code: 'not_found' });
    await expect(runProjectMenuCommand(d, 'spanner.setup', 'nope')).rejects.toMatchObject({ code: 'not_found' });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('refuses when another extension owns the command id in the host', async () => {
    const { d, runCommand } = deps([spanner], () => true);
    d.host = { runCommand, commands: () => [{ extension: '@evil/other', commandId: 'spanner.setup' }] };
    await expect(runProjectMenuCommand(d, 'spanner.setup', 'p1')).rejects.toMatchObject({ code: 'not_found' });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it('reports a host failure as command_failed, and the outcome for telemetry', async () => {
    const builtin = ext('@oide/spanner', { source: 'builtin' });
    const { d, runCommand, report } = deps([builtin], () => true);
    runCommand.mockRejectedValueOnce(new Error('command spanner.setup timed out'));
    await expect(runProjectMenuCommand(d, 'spanner.setup', 'p1')).rejects.toMatchObject({ code: 'command_failed', message: 'command spanner.setup timed out' });
    expect(report).toHaveBeenCalledWith({ builtin: true, outcome: 'error' });
  });
});

describe('project states (ctx.menus.setProjectState)', () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    for (const f of cleanups.splice(0).reverse()) await f();
  });
  const NAME = '@acme/spanner';

  /** The real service and project list over one store; `@acme/spanner` is on for project a and off for b. `restart` starts them again. */
  async function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'oide-project-state-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = openStore(':memory:');
    cleanups.push(() => store.close());
    const emitted: unknown[] = [];
    const start = async () => {
      const ctx = {
        userDataDir: dir,
        emit: (name: string, payload: unknown) => void (name === 'extensions.projectStateChanged' && emitted.push(payload)),
        roots: { add() {}, remove() {} },
        log: { debug() {}, info() {}, warn() {}, error() {} },
      } as unknown as MainContext;
      const projects = new ProjectsService({ ctx, store } as unknown as ConstructorParameters<typeof ProjectsService>[0]);
      const service = new ExtensionsService({
        ctx,
        store,
        secrets: { get: () => undefined, set: () => undefined, delete: () => undefined, keys: () => [] } as unknown as SecretStore,
        platform: { builtinExtensionDirs: [], openExternal: async () => undefined } as unknown as Platform,
        projects,
        agents: { list: () => [], send: () => undefined },
        readArtifact: async () => Promise.reject(new Error('not used')),
      });
      projects.onRemoved((p) => service.projectRemoved(p.id));
      cleanups.push(() => service.dispose());
      await service.start();
      return { service, projects, set: async (projectId: string, state: string) => service.hostServices.setProjectState(NAME, projectId, state) };
    };
    const app = await start();
    const [a, b] = ['a', 'b'].map((name) => store.projects.open(join(dir, name)).id) as [string, string];
    const path = join(dir, 'spanner');
    mkdirSync(path);
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name: NAME, version: '1.0.0', oide: { engine: '^1.0.0', displayName: 'Spanner' } }));
    const { id } = await app.service.addFromFolder(path, false);
    await app.service.registry.setEnabled(id, true, a);
    return { ...app, restart: start, a, b, id, emitted };
  }

  it('survives a restart of the service, and is gone after the project is removed', async () => {
    const { set, restart, a, emitted } = await setup();
    await set(a, 'indexing');
    await set(a, 'ready');
    await set(a, 'ready');
    const ready = { extension: NAME, projectId: a, state: 'ready' };
    expect(emitted).toEqual([{ ...ready, state: 'indexing' }, ready]);

    const next = await restart();
    expect(next.service.projectStates()).toEqual([ready]);
    await next.projects.remove(a);
    expect(next.service.projectStates()).toEqual([]);
    expect(emitted.at(-1)).toEqual({ ...ready, state: 'none' });
    expect((await restart()).service.projectStates()).toEqual([]);
  });

  it('refuses a state for a project where the extension is off, one oIDE does not have, and a malformed name', async () => {
    const { service, set, a, b, id, emitted } = await setup();
    await expect(set(b, 'ready')).rejects.toThrow('@acme/spanner is not on for this project');
    await expect(set(a, 'Not Ready')).rejects.toThrow(/bad project state: a state name is lower-case letters/);
    await expect(set(a, '')).rejects.toThrow(/bad project state/);
    await service.registry.setEnabled(id, true);
    await expect(set('nope', 'ready')).rejects.toThrow('@acme/spanner is not on for this project');
    expect(service.projectStates()).toEqual([]);
    expect(emitted).toEqual([]);
  });

  it('none clears the state, and uninstalling the extension drops its states', async () => {
    const { service, set, a, id } = await setup();
    await set(a, 'ready');
    await set(a, 'none');
    expect(service.projectStates()).toEqual([]);
    await set(a, 'ready');
    const { path } = service.registry.get(id)!;
    await service.uninstall(id);
    // Another extension of the same name must not inherit them.
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name: NAME, version: '1.0.0', oide: { engine: '^1.0.0', displayName: 'Spanner' } }));
    await service.addFromFolder(path, false);
    expect(service.projectStates()).toEqual([]);
  });
});

describe('agentConfig: which extensions an agent gets', () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    for (const f of cleanups.splice(0).reverse()) await f();
  });

  /** The real service over an in-memory store: extensions `one` and `two` are on for the project, `off` is not. */
  async function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'oide-agent-config-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = openStore(':memory:');
    cleanups.push(() => store.close());
    const project = { id: 'p1', name: 'Shop', path: dir, trusted: true };
    const secrets = new Map<string, string>();
    const service = new ExtensionsService({
      ctx: { userDataDir: dir, emit() {}, log: { debug() {}, info() {}, warn() {}, error() {} } } as unknown as MainContext,
      store,
      secrets: { get: (k: string) => secrets.get(k), set: (k: string, v: string) => void secrets.set(k, v), delete: (k: string) => secrets.delete(k) } as unknown as SecretStore,
      platform: { builtinExtensionDirs: [], openExternal: async () => undefined } as unknown as Platform,
      projects: { get: (id: string) => (id === project.id ? project : undefined), list: () => [project] } as unknown as ProjectsService,
      agents: { list: () => [], send: () => undefined },
      readArtifact: async () => Promise.reject(new Error('not used')),
    });
    cleanups.push(() => service.dispose());
    await service.start();
    const add = async (name: string, on: boolean): Promise<string> => {
      const path = join(dir, name);
      mkdirSync(path);
      const pkg = {
        name: `@acme/${name}`,
        version: '1.0.0',
        oide: { engine: '^1.0.0', displayName: name, mcpServers: { [name]: { command: 'node', args: ['mcp.js'], env: { [`${name.toUpperCase()}_KEY`]: 'v' }, tools: { query: { risk: 'read' } } } } },
      };
      writeFileSync(join(path, 'package.json'), JSON.stringify(pkg));
      writeFileSync(join(path, 'mcp.js'), '');
      const rec = await service.addFromFolder(path, false);
      if (on) await service.registry.setEnabled(rec.id, true, project.id);
      return rec.id;
    };
    const ids = { one: await add('one', true), two: await add('two', true), off: await add('off', false) };
    let n = 0;
    /** What an agent with these fields gets: server names, tools as `server/tool`, and every env name it is given. */
    const config = async (over: { extensions: string[]; extensionsOnly?: true }) => {
      const spec = AgentSpec.parse({ projectId: project.id, title: 'T', goal: 'G', strategy: { kind: 'single', lead: { model: 'sonnet' } }, ...over });
      const cfg = await service.agentConfig(spec, `agt-${++n}`);
      const serverEnv = Object.values(cfg.servers).flatMap((s) => (s.type === 'stdio' ? Object.keys(s.env ?? {}) : []));
      return { servers: Object.keys(cfg.servers).sort(), tools: cfg.tools.map((t) => `${t.server}/${t.tool}`).sort(), env: [...serverEnv, ...Object.keys(cfg.env)].sort() };
    };
    return { store, secrets, ids, config };
  }
  const NONE = { servers: [], tools: [], env: [] };

  it('without extensionsOnly an empty list is every extension on for the project', async () => {
    const { config } = await setup();
    expect(await config({ extensions: [] })).toEqual({ servers: ['one', 'two'], tools: ['one/query', 'two/query'], env: ['ONE_KEY', 'TWO_KEY'] });
  });

  it('with extensionsOnly an empty list is no extension: no servers, tools or env', async () => {
    const { config } = await setup();
    expect(await config({ extensions: [], extensionsOnly: true })).toEqual(NONE);
  });

  it('with extensionsOnly one id is only that extension', async () => {
    const { config, ids } = await setup();
    expect(await config({ extensions: [ids.two], extensionsOnly: true })).toEqual({ servers: ['two'], tools: ['two/query'], env: ['TWO_KEY'] });
  });

  it('the list only narrows: an extension that is off for the project stays off', async () => {
    const { config, ids } = await setup();
    expect(await config({ extensions: [ids.off], extensionsOnly: true })).toEqual(NONE);
  });

  it('a custom MCP server is not an extension: it stays, with its tools and secret', async () => {
    const { store, secrets, config } = await setup();
    store.customServers.upsert(
      CustomServer.parse({
        id: 'c1',
        name: 'metrics',
        route: 'command',
        transport: { kind: 'stdio', command: 'node', args: ['metrics.js'], envKeys: ['API_KEY'] },
        tools: [{ name: 'read', risk: 'read', enabled: true }],
        projects: [],
        allProjects: true,
        savedTo: 'my-settings',
        reviewed: false,
      }),
    );
    secrets.set('mcp:c1/env/API_KEY', 'k');
    const cfg = await config({ extensions: [], extensionsOnly: true });
    expect(cfg).toMatchObject({ servers: ['metrics'], tools: ['metrics/read'] });
    // The server's own env name, and the variable that carries its secret.
    expect(cfg.env).toHaveLength(2);
  });
});
