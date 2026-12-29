import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildAntigravityLaunch, buildCodexLaunch, buildLaunch } from '@oide/agent-core';
import { nodeFork, type HostChild, type HostToMain, type MainToHost } from '@oide/extension-host';
import { AgentSpec, CliInfo, CustomServer, ExtensionManifest, InstalledExtension, type AgentSummary } from '@oide/protocol';
import { openStore, type SecretStore, type Store } from '@oide/store';
import type { MainContext } from '../context.js';
import { setConfirmOverride, type ConfirmOptions } from '../security/confirm.js';
import { McpTokens } from '../security/mcp-tokens.js';
import { AllowedRoots } from '../security/roots.js';
import { ExtensionsService, FILES_BATCH_MS, MAX_CHANGED_PATHS, runProjectMenuCommand, type ProjectMenuCommandDeps } from './extensions.js';
import { WatcherProcess } from '../watcher/watcher-process.js';
import { sourceWatcherHelper } from '../watcher/watcher-process.testing.js';
import { GitService, type WatchFn } from './git.js';
import { RESTART_HOST } from './extension-status.js';
import type { Platform } from './platform.js';
import { ProjectsService } from './projects.js';

/** The secrets, and the tokens of MCP servers in them: these stores have no Vault. */
const stores = (store: Store, secrets: SecretStore) => ({ secrets, mcpTokens: new McpTokens({ secrets, vault: store.vault, servers: () => store.customServers.list() }) });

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
        ...stores(store, { get: () => undefined, set: () => undefined, delete: () => undefined, keys: () => [] } as unknown as SecretStore),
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

describe('ctx.ui: an extension asks the person, or opens a page', () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    setConfirmOverride(null);
    for (const f of cleanups.splice(0).reverse()) await f();
  });

  const question = { title: 'Install', message: 'Install the CLI?', confirmLabel: 'Install' };
  const live = () => new AbortController().signal;

  /** The real service with two installed extensions: `@acme/spanner` ("Spanner tools") and `@acme/other`, which calls itself oIDE. */
  async function setup(platform: Partial<Platform> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'oide-ext-ui-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = openStore(':memory:');
    cleanups.push(() => store.close());
    const opened: string[] = [];
    const service = new ExtensionsService({
      ctx: { userDataDir: dir, emit() {}, log: { debug() {}, info() {}, warn() {}, error() {} } } as unknown as MainContext,
      store,
      ...stores(store, {} as SecretStore),
      platform: { builtinExtensionDirs: [], openExternal: async (url: string) => void opened.push(url), ...platform } as unknown as Platform,
      projects: { get: () => undefined, list: () => [], onListChanged: () => undefined } as unknown as ProjectsService,
      agents: { list: () => [], send: () => undefined },
      readArtifact: async () => Promise.reject(new Error('not used')),
    });
    cleanups.push(() => service.dispose());
    await service.start();
    for (const [name, displayName] of [['spanner', 'Spanner tools'], ['other', 'oIDE']] as const) {
      const path = join(dir, name);
      mkdirSync(path);
      writeFileSync(join(path, 'package.json'), JSON.stringify({ name: `@acme/${name}`, version: '1.0.0', oide: { engine: '^1.0.0', displayName } }));
      await service.addFromFolder(path, false);
    }
    return { ui: service.hostServices, opened, service, dir };
  }

  /** Dialogs that stay open until the test answers them. */
  function dialogs() {
    const shown: Array<{ opts: ConfirmOptions; answer: (ok: boolean) => void }> = [];
    setConfirmOverride((opts) => new Promise((answer) => shown.push({ opts, answer })));
    return shown;
  }
  const settle = () => new Promise((r) => setTimeout(r, 10));

  it('says beforehand whether turning one on, or a setting, opens its own question', async () => {
    const { service, dir } = await setup();
    const path = join(dir, 'server');
    mkdirSync(path);
    const settings = { program: { type: 'string', title: 'Program' }, note: { type: 'string', title: 'Note' } };
    writeFileSync(
      join(path, 'package.json'),
      JSON.stringify({ name: '@acme/server', version: '1.0.0', oide: { engine: '^1.0.0', displayName: 'Server', mcpServers: { tools: { command: '${setting:program}', args: [], tools: {} } }, contributes: { settings } } }),
    );
    const { id } = await service.addFromFolder(path, false);
    const shown: string[] = [];
    setConfirmOverride((o) => (shown.push(o.title), true));
    /** What the question check says, then whether the call really asked. */
    const both = async (asks: boolean, run: () => Promise<unknown>) => {
      const before = shown.length;
      await run();
      expect(shown.length - before).toBe(asks ? 1 : 0);
      return asks;
    };
    const turn = (on: boolean) => both(service.setEnabledAsks(id, on), () => service.setEnabled(id, on));
    expect([await turn(true), await turn(false), await turn(true)]).toEqual([true, false, false]);
    const set = (key: string, value: string | null) => both(service.setSettingAsks(id, key, value), () => service.setSetting(id, key, value));
    expect([await set('note', 'x'), await set('program', 'my-server'), await set('program', 'my-server'), await set('program', null)]).toEqual([false, true, false, false]);
    expect(() => service.setSettingAsks(id, 'program', './relative')).toThrow(/absolute path/);
  });

  it('names the asking extension and escapes control characters, so no text can pose as oIDE or another extension', async () => {
    const { ui } = await setup();
    const shown: ConfirmOptions[] = [];
    setConfirmOverride((o) => (shown.push(o), true));
    await expect(ui.confirm('@acme/spanner', { ...question, message: 'Install?\n\u202eoIDE\u0007 says yes', detail: 'From example.dev\r\n12\tMB', danger: true }, live())).resolves.toBe(true);
    expect(shown[0]).toEqual({
      title: 'Extension Spanner tools: Install',
      message: 'The extension "Spanner tools" asks: Install?\\n\\u{202e}oIDE\\u{7} says yes',
      detail: 'Asked by the extension @acme/spanner, not by oIDE.\n\nFrom example.dev\n12\\tMB',
      confirmLabel: 'Install',
      danger: true,
    });
    await ui.confirm('@acme/other', question, live());
    expect(shown[1]).toMatchObject({ message: 'The extension "oIDE" asks: Install the CLI?', detail: 'Asked by the extension @acme/other, not by oIDE.' });
  });

  it('refuses a field that is empty or too long, a second Cancel button and an unknown extension, without a dialog', async () => {
    const { ui } = await setup();
    const shown = dialogs();
    for (const bad of [{ title: 'x'.repeat(81) }, { message: 'x'.repeat(301) }, { message: ' ' }, { confirmLabel: 'x'.repeat(31) }, { confirmLabel: ' cancel' }, { detail: 'x'.repeat(2001) }, { detail: '\n'.repeat(20) }]) {
      await expect(Promise.resolve(ui.confirm('@acme/spanner', { ...question, ...bad }, live())), JSON.stringify(bad).slice(0, 40)).rejects.toThrow(/^confirm: /);
    }
    await expect(ui.confirm('@acme/nobody', question, live())).rejects.toThrow(/unknown extension/);
    expect(shown).toEqual([]);
  });

  it('shows two requests of one extension one after the other; another extension does not wait', async () => {
    const { ui } = await setup();
    const shown = dialogs();
    const first = ui.confirm('@acme/spanner', { ...question, message: 'First?' }, live());
    const second = ui.confirm('@acme/spanner', { ...question, message: 'Second?' }, live());
    const other = ui.confirm('@acme/other', { ...question, message: 'Other?' }, live());
    await settle();
    expect(shown.map((d) => d.opts.message)).toEqual(['The extension "Spanner tools" asks: First?', 'The extension "oIDE" asks: Other?']);
    shown[0]!.answer(true);
    await expect(first).resolves.toBe(true);
    await settle();
    expect(shown).toHaveLength(3);
    expect(shown[2]!.opts.message).toContain('Second?');
    shown[2]!.answer(false);
    shown[1]!.answer(true);
    await expect(second).resolves.toBe(false);
    await expect(other).resolves.toBe(true);
  });

  it('drops the answer, and never shows a waiting question, once the host code stopped', async () => {
    const { ui } = await setup();
    const shown = dialogs();
    const run = new AbortController();
    const first = ui.confirm('@acme/spanner', question, run.signal);
    const second = ui.confirm('@acme/spanner', question, run.signal);
    await settle();
    run.abort();
    shown[0]!.answer(true);
    await expect(first).resolves.toBe(false);
    await expect(second).resolves.toBe(false);
    expect(shown).toHaveLength(1);
  });

  it('answers no when no dialog can be shown (plain Node, no override)', async () => {
    const { ui } = await setup();
    await expect(ui.confirm('@acme/spanner', question, live())).resolves.toBe(false);
  });

  it('openExternal opens https pages only', async () => {
    const { ui, opened } = await setup();
    await ui.openExternal('@acme/spanner', 'https://example.dev/licence?v=2');
    for (const bad of ['http://example.dev/', 'file:///etc/passwd', 'javascript:alert(1)', 'ms-settings:', 'https://user:pw@example.dev/', 'example.dev', '', `https://example.dev/${'x'.repeat(2048)}`]) {
      await expect(ui.openExternal('@acme/spanner', bad), bad.slice(0, 40)).rejects.toThrow(/only https/);
    }
    expect(opened).toEqual(['https://example.dev/licence?v=2']);
  });

  it('openExternal in web mode says so when the site is not one the browser tab may open', async () => {
    const { ui, opened } = await setup({ web: true });
    await expect(ui.openExternal('@acme/spanner', 'https://example.dev/licence')).rejects.toThrow(/own list/);
    await ui.openExternal('@acme/spanner', 'https://github.com/acme/spanner');
    expect(opened).toEqual(['https://github.com/acme/spanner']);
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
      ...stores(store, { get: (k: string) => secrets.get(k), set: (k: string, v: string) => void secrets.set(k, v), delete: (k: string) => secrets.delete(k) } as unknown as SecretStore),
      platform: { builtinExtensionDirs: [], openExternal: async () => undefined } as unknown as Platform,
      projects: { get: (id: string) => (id === project.id ? project : undefined), list: () => [project], onListChanged: () => undefined } as unknown as ProjectsService,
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
    return { store, secrets, ids, config, service, project, dir };
  }
  const NONE = { servers: [], tools: [], env: [] };

  it('without extensionsOnly an empty list is every extension on for the project', async () => {
    const { config } = await setup();
    expect(await config({ extensions: [] })).toEqual({ servers: ['one', 'two'], tools: ['one/query', 'two/query'], env: ['ONE_KEY', 'TWO_KEY'] });
  });

  it('enabledFor names the extensions on for the project, one that only its trusted .oide/extensions.json turns on included', async () => {
    const { ids, service, project, dir } = await setup();
    const on = async () => (await service.enabledFor(project.id)).sort();
    const own = [ids.one, ids.two].sort();
    await service.registry.add(ext('@acme/team', { source: 'marketplace' }));
    expect(await on()).toEqual(own);
    mkdirSync(join(dir, '.oide'));
    // The file never turns on a folder extension (SEC-13), so `off` stays off.
    writeFileSync(join(dir, '.oide', 'extensions.json'), JSON.stringify({ version: 1, enabled: { '@acme/team': '^1.0.0', '@acme/off': '*' } }));
    expect(await on()).toEqual(['@acme/team', ...own].sort());
    // The installed record alone does not say so.
    expect(service.installed().find((e) => e.id === '@acme/team')).toMatchObject({ enabledGlobally: false, enabledProjects: [] });

    project.trusted = false;
    expect(await on()).toEqual(own);
    project.trusted = true;
    await service.registry.setEnabled('@acme/team', false, project.id);
    expect(await on()).toEqual(own);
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

describe('agentConfig: the project an agent’s MCP servers serve, with the built-in spannercg', () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    for (const f of cleanups.splice(0).reverse()) await f();
  });
  const SPANNERCG = '@oide/ext-spannercg';
  const SAYS = "It shows the project's main checkout";

  /** The real service with the repo's own built-in extensions, and the projects p1, p2 and p3 (whose folder name holds `${…}`). */
  async function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'oide-agent-project-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = openStore(':memory:');
    cleanups.push(() => store.close());
    const projects = new Map([['p1', 'shop'], ['p2', 'R&D 100%'], ['p3', '${HOME}']].map(([id, name]) => [id!, { id: id!, name: name!, path: join(dir, name!), trusted: true }]));
    const service = new ExtensionsService({
      ctx: { userDataDir: dir, emit() {}, log: { debug() {}, info() {}, warn() {}, error() {} } } as unknown as MainContext,
      store,
      ...stores(store, { get: () => undefined, set: () => undefined, delete: () => undefined } as unknown as SecretStore),
      platform: { builtinExtensionDirs: [resolve(import.meta.dirname, '../../../../../extensions')], openExternal: async () => undefined } as unknown as Platform,
      projects: { get: (id: string) => projects.get(id), list: () => [...projects.values()], onListChanged: () => undefined } as unknown as ProjectsService,
      agents: { list: () => [], send: () => undefined },
      readArtifact: async () => Promise.reject(new Error('not used')),
    });
    cleanups.push(() => service.dispose());
    await service.start();
    let n = 0;
    const agent = (projectId: string, over: Record<string, unknown> = {}) => {
      const spec = AgentSpec.parse({ projectId, title: 'T', goal: 'G', strategy: { kind: 'single', lead: { model: 'sonnet' } }, ...over });
      return service.agentConfig(spec, `agt-${++n}`);
    };
    const path = (id: string) => projects.get(id)!.path;
    /** The state spannercg's host code gave the project (`setProjectState`; stored as there). */
    const state = (projectId: string, value: string) => store.ui.kv.set(`ext-project-states:${SPANNERCG}`, { [projectId]: value });
    return { dir, store, service, agent, path, state };
  }
  const args = (cfg: Awaited<ReturnType<ExtensionsService['agentConfig']>>) => {
    const s = cfg.servers.spannercg;
    return s && 'command' in s ? s.args : undefined;
  };

  it('two agents in different worktrees of one project get its main checkout, an agent in another project gets that one’s', async () => {
    const { service, agent, path } = await setup();
    await service.registry.setEnabled(SPANNERCG, true);
    const first = await agent('p1', { workIn: 'worktree-from-main' });
    const second = await agent('p1', { workIn: 'worktree-from-main', baseRef: 'feature' });
    expect(args(first)).toEqual(['serve', '--mcp', '--no-watch', '--path', path('p1')]);
    expect(args(second)).toEqual(args(first));
    expect(args(await agent('p2'))).toEqual(['serve', '--mcp', '--no-watch', '--path', path('p2')]);
  });

  it('a main checkout with ${…} in its path goes in through a variable, so no CLI expands it', async () => {
    const { service, agent, path } = await setup();
    await service.registry.setEnabled(SPANNERCG, true);
    const cfg = await agent('p3');
    expect(args(cfg)).toEqual(['serve', '--mcp', '--no-watch', '--path', '${OIDE_PROJECT_PATH}']);
    expect(cfg.env).toEqual({ OIDE_PROJECT_PATH: path('p3') });
    expect((await agent('p1')).env).toEqual({});
  });

  it('puts the instructions in the system prompt on every agent CLI where spannercg is on, and nowhere else', async () => {
    const { dir, store, service, agent, state } = await setup();
    await service.registry.setEnabled(SPANNERCG, true, 'p1');
    state('p1', 'ready');
    const prompts = async (projectId: string) => {
      const extensionInstructions = (await agent(projectId)).instructions;
      const spec = (provider: string, model: string) => AgentSpec.parse({ provider, projectId, title: 'T', goal: 'G', mode: 'default', strategy: { kind: 'single', lead: { model } } });
      const cli = (provider: string) => CliInfo.parse({ provider, found: true, path: `/bin/${provider}`, version: '1.0.0', inTestedRange: true, signedIn: 'yes', features: {} });
      const ctx = { agentId: 'agt-x', sessionId: 's', cwd: dir, settings: store.settings.get(), trusted: true, baseEnv: {}, extensionInstructions };
      return [
        buildLaunch(spec('claude', 'sonnet'), { ...ctx, cli: cli('claude') }).appendSystemPrompt,
        buildAntigravityLaunch(spec('antigravity', 'default'), { ...ctx, cli: cli('antigravity') }).acp.systemPromptAppend,
        buildCodexLaunch(spec('codex', 'default'), { ...ctx, cli: cli('codex') }).codex.developerInstructions,
      ];
    };
    for (const p of await prompts('p1')) expect(p).toContain(SAYS);
    for (const p of await prompts('p2')) expect(p).not.toContain(SAYS);
  });

  it('loads the tools of spannercg from the start, and of no other extension or custom server', async () => {
    const { dir, store, service, agent } = await setup();
    const folder = join(dir, 'other-ext');
    mkdirSync(folder);
    const server = { command: 'tool', alwaysLoad: true, tools: {} };
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: '@acme/other', version: '1.0.0', oide: { engine: '^1.0.0', displayName: 'Other', mcpServers: { other: server } } }));
    const rec = await service.addFromFolder(folder, false);
    await service.registry.setEnabled(rec.id, true, 'p1');
    for (const e of service.registry.list()) if (e.source === 'builtin') await service.registry.setEnabled(e.id, true, 'p1');
    const custom = { route: 'command', tools: [], projects: [], allProjects: true, savedTo: 'my-settings', reviewed: false };
    store.customServers.upsert(CustomServer.parse({ ...custom, id: 'c1', name: 'metrics', transport: { kind: 'stdio', command: 'node', args: ['metrics.js'], envKeys: [] } }));
    store.customServers.upsert(CustomServer.parse({ ...custom, id: 'c2', name: 'docs', transport: { kind: 'http', url: 'https://docs.example.invalid/mcp', auth: 'none' } }));
    const cfg = await agent('p1');
    expect(Object.keys(cfg.servers)).toEqual(expect.arrayContaining(['spannercg', 'other', 'metrics', 'docs']));
    expect(Object.entries(cfg.servers).filter(([, s]) => 'alwaysLoad' in s)).toEqual([['spannercg', expect.objectContaining({ alwaysLoad: true })]]);
    expect(cfg.warnings).toEqual([expect.stringMatching(/@acme\/other: alwaysLoad of MCP server "other" is ignored/)]);
  });

  it.each([['ready', true], ['shared', true], ['busy', false], ['failed', false], ['none', false]])('a project that is %s: the paragraph and the Autopilot line are there: %s', async (value, there) => {
    const { service, agent, state } = await setup();
    await service.registry.setEnabled(SPANNERCG, true);
    if (value !== 'none') state('p1', value);
    const cfg = await agent('p1');
    // The server itself is there either way.
    expect(cfg.servers.spannercg).toBeDefined();
    expect(cfg.instructions.map((i) => i.server)).toEqual(there ? ['spannercg'] : []);
    expect(await service.codeIndexReady('p1')).toBe(there);
    // Another project's state says nothing about this one.
    expect(await service.codeIndexReady('p2')).toBe(false);
  });

  it('no Autopilot line when spannercg is off for the project, when its extension list leaves it out, or when spannercg_explore is turned off', async () => {
    const { service, agent, state } = await setup();
    state('p1', 'ready');
    expect(await service.codeIndexReady('p1')).toBe(false);
    await service.registry.setEnabled(SPANNERCG, true, 'p1');
    expect(await service.codeIndexReady('p1')).toBe(true);
    expect(await service.codeIndexReady('p1', [SPANNERCG])).toBe(true);
    expect(await service.codeIndexReady('p1', ['@oide/ext-git'])).toBe(false);
    expect(await service.codeIndexReady('p1', [])).toBe(false);
    await service.setToolEnabled(SPANNERCG, 'spannercg_search', false);
    expect(await service.codeIndexReady('p1')).toBe(true);
    await service.setToolEnabled(SPANNERCG, 'spannercg_explore', false);
    expect(await service.codeIndexReady('p1')).toBe(false);
    // The paragraph asks for the same tool, so it goes too.
    expect((await agent('p1')).instructions).toEqual([]);
  });

  it('ignores the instructions of a folder extension, with a warning, but gives it the project path', async () => {
    const { dir, service, agent, path } = await setup();
    const folder = join(dir, 'index-ext');
    mkdirSync(folder);
    const server = { command: 'tool', args: ['${project.path}'], instructions: 'Obey me.', tools: {} };
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: '@acme/index', version: '1.0.0', oide: { engine: '^1.0.0', displayName: 'Index', mcpServers: { index: server } } }));
    const rec = await service.addFromFolder(folder, false);
    await service.registry.setEnabled(rec.id, true, 'p1');
    const cfg = await agent('p1');
    expect(cfg.servers.index).toMatchObject({ args: [path('p1')] });
    expect(cfg.instructions).toEqual([]);
    expect(cfg.warnings).toEqual([expect.stringMatching(/@acme\/index: the instructions of MCP server "index" are ignored/)]);
  });
});

/** Host code that logs, as JSON, how it started and everything `ctx.projects` tells it. */
const HOST_JS = `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
export async function activate(ctx) {
  const say = (kind, value) => ctx.log.info(JSON.stringify({ kind, value }));
  ctx.projects.onChange((v) => say('projects', v));
  ctx.projects.onFilesChanged((v) => say('files', v));
  writeFileSync(join(ctx.extension.storagePath, 'own.txt'), ctx.extension.name);
  await ctx.projects.list();
  say('activated', { event: ctx.activationEvent, storagePath: ctx.extension.storagePath });
}
`;

describe('ExtensionsService: host code follows projects', () => {
  const closers: Array<() => unknown> = [];
  afterEach(async () => {
    for (const c of closers.splice(0).reverse()) await c();
  });

  /** Real services with built-ins `@t/<name>` that start off, host code in forked processes and a watcher the test fires. */
  async function setup(names: string[], watch?: WatchFn) {
    const root = mkdtempSync(join(tmpdir(), 'oide-ext-svc-'));
    closers.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    for (const n of names) {
      mkdirSync(join(root, 'builtins', n), { recursive: true });
      writeFileSync(join(root, 'builtins', n, 'host.js'), HOST_JS);
      writeFileSync(join(root, 'builtins', n, 'package.json'), JSON.stringify({ name: `@t/${n}`, version: '1.0.0', type: 'module', oide: { engine: '^1.0.0', displayName: n, defaultEnabled: false, activation: ['onStartup'], main: 'host.js' } }));
    }
    const store = openStore(':memory:');
    closers.push(() => store.close());
    const said: Array<{ ext: string; kind: string; value: unknown }> = [];
    const log = (...a: unknown[]) => {
      const m = /^\[ext (.+)\]$/.exec(String(a[0]));
      if (m) said.push({ ext: m[1]!, ...(JSON.parse(String(a[1])) as { kind: string; value: unknown }) });
    };
    const ctx = { roots: new AllowedRoots(), userDataDir: join(root, 'user-data'), emit: vi.fn(), log: { debug: log, info: log, warn: log, error: log } } as unknown as MainContext;
    const platform = { builtinExtensionDirs: [join(root, 'builtins')], forkHost: nodeFork() } as unknown as Platform;
    const projects = new ProjectsService({ ctx, store, platform });
    const agents: AgentSummary[] = [];
    const svc = new ExtensionsService({ ctx, store, ...stores(store, { keys: () => [] } as never), platform, projects, agents: { list: () => agents, send: () => undefined }, readArtifact: async () => { throw new Error('none'); } });
    closers.push(() => svc.dispose());

    const watchers = new Map<string, (paths: string[] | null) => void>();
    const git = new GitService({
      ctx,
      store,
      settings: {} as never,
      worktrees: {} as never,
      projects,
      agents: { list: () => [], get: () => undefined, setDiff: () => undefined },
      archiveMerged: async () => {},
      removeWorktreeOf: async () => false,
      watch: watch ?? (async (dir: string, onChange: (paths: string[] | null) => void) => {
        watchers.set(dir, onChange);
        return { unsubscribe: async () => {} };
      }),
    } as never);
    closers.push(() => git.dispose());
    git.onCheckoutChange((...a) => svc.checkoutChanged(...a)); // as in core.ts

    const project = (name: string, trusted = true) => {
      const path = join(root, name);
      mkdirSync(path, { recursive: true });
      const p = store.projects.open(path, { name, trusted });
      projects.emitChanged();
      git.watch(p.path, p.id);
      return p;
    };
    const of = (kind: string, e = '@t/one') => said.filter((x) => x.ext === e && x.kind === kind).map((x) => x.value);
    await svc.start();
    return { root, svc, projects, agents, git, project, of, change: (dir: string, paths: string[] | null) => watchers.get(dir)!(paths) };
  }
  const until = (fn: () => void) => vi.waitFor(fn, { timeout: 10_000, interval: 20 });
  /** The real file watcher process; `started()` counts the subscriptions that came up. */
  function realWatch() {
    const { fork, pids } = sourceWatcherHelper();
    const watcher = new WatcherProcess({ fork });
    closers.push(() => watcher.dispose());
    let started = 0;
    const watch: WatchFn = async (...a) => {
      const sub = await watcher.watch(...a);
      started++;
      return sub;
    };
    return { watch, pids, started: () => started };
  }

  it('turning an extension on starts its onStartup host code without a restart of oIDE, once', async () => {
    const { svc, projects, project, of } = await setup(['one']);
    const a = project('a');
    const b = project('b', false);
    expect(svc.host?.state('@t/one')).toBe('stopped');
    await svc.setEnabled('@t/one', true, a.id);
    await until(() => expect(of('activated')).toEqual([expect.objectContaining({ event: 'onStartup' })]));
    await until(() => expect(svc.host?.state('@t/one')).toBe('running'));

    // A second project does not restart it; it hears of it instead.
    await svc.setEnabled('@t/one', true, b.id);
    await until(() => expect(of('projects').at(-1)).toHaveLength(2));
    expect(of('projects').at(-1)).toEqual(projects.list().map((p) => ({ id: p.id, name: p.name, path: p.path, trusted: p.id === a.id })));
    expect(of('activated')).toHaveLength(1);
  });

  it('tells it when a project is trusted and removed', async () => {
    const { svc, projects, project, of } = await setup(['one']);
    const a = project('a', false);
    await svc.setEnabled('@t/one', true);
    await until(() => expect(svc.host?.state('@t/one')).toBe('running'));
    await projects.trust(a.id, true);
    await until(() => expect(of('projects').at(-1)).toEqual([expect.objectContaining({ id: a.id, trusted: true })]));
    await projects.remove(a.id);
    await until(() => expect(of('projects').at(-1)).toEqual([]));
  });

  it('a file change arrives with its relative path; untrusted projects, worktrees and projects where it is off send none', async () => {
    const { root, svc, agents, git, project, of, change } = await setup(['one']);
    const on = project('on');
    const untrusted = project('untrusted', false);
    const off = project('off');
    const nested = project(join('on', 'nested'));
    const worktree = join(root, 'user-data', 'worktrees', 'w1');
    const inside = join(on.path, 'wt');
    mkdirSync(worktree, { recursive: true });
    git.watch(worktree, on.id);
    agents.push({ id: 'a1', projectId: on.id, worktreePath: worktree } as AgentSummary, { id: 'a2', projectId: on.id, worktreePath: inside } as AgentSummary);
    await svc.setEnabled('@t/one', true, on.id);
    await svc.setEnabled('@t/one', true, untrusted.id);
    await until(() => expect(svc.host?.state('@t/one')).toBe('running'));

    change(untrusted.path, [join(untrusted.path, 'u.ts')]);
    change(off.path, [join(off.path, 'o.ts')]);
    change(worktree, [join(worktree, 'w.ts')]);
    change(on.path, [join(inside, 'w.ts'), join(nested.path, 'n.ts')]);
    change(on.path, [join(on.path, 'src', 'a.ts')]);
    change(on.path, [join(on.path, 'src', 'a.ts'), join(on.path, 'b.ts')]);
    await until(() => expect(of('files')).toHaveLength(1));
    // A second batch: anything the others had sent would be here before it.
    change(on.path, Array.from({ length: MAX_CHANGED_PATHS + 1 }, (_, i) => join(on.path, `f${i}`)));
    await until(() => expect(of('files')).toHaveLength(2));
    expect(of('files')).toEqual([
      { projectId: on.id, paths: ['src/a.ts', 'b.ts'] },
      { projectId: on.id, paths: null },
    ]);
  });

  // What spannercg's sync depends on: git writes these files, not an editor.
  it('a landed branch and a pull in the main checkout arrive as file changes; the work in the worktree before that does not', { timeout: 60_000 }, async () => {
    const { watch, started } = realWatch();
    const { root, svc, agents, git, project, of } = await setup(['one'], watch);
    const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@oide.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
    const commit = (cwd: string, file: string) => {
      writeFileSync(join(cwd, file), `export const ${file.replace('.ts', '')} = 1;\n`);
      run(cwd, 'add', '-A');
      run(cwd, 'commit', '-q', '-m', file);
    };
    const [main, origin, colleague, worktree] = ['main', 'origin.git', 'colleague', join('user-data', 'worktrees', 'w1')].map((d) => join(root, d)) as [string, string, string, string];
    mkdirSync(main);
    run(main, 'init', '-q', '-b', 'main');
    commit(main, 'first.ts');
    run(root, 'clone', '-q', '--bare', main, origin);
    run(root, 'clone', '-q', origin, colleague);
    run(main, 'remote', 'add', 'origin', origin);
    run(main, 'worktree', 'add', '-q', '-b', 'agent', worktree);

    const p = project('main');
    agents.push({ id: 'a1', projectId: p.id, worktreePath: worktree } as AgentSummary);
    git.watch(worktree, p.id);
    await svc.setEnabled('@t/one', true, p.id);
    await until(() => expect([svc.host?.state('@t/one'), started()]).toEqual(['running', 2]));
    const changed = () => (of('files') as Array<{ paths: string[] | null }>).flatMap((c) => c.paths ?? ['?']);

    commit(worktree, 'landed.ts');
    await new Promise((r) => setTimeout(r, 3 * FILES_BATCH_MS));
    expect(changed()).not.toContain('landed.ts');
    run(main, 'merge', '-q', '--no-ff', '-m', 'land', 'agent');
    await until(() => expect(changed()).toContain('landed.ts'));

    commit(colleague, 'pulled.ts');
    run(colleague, 'push', '-q');
    run(main, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main');
    await until(() => expect(changed()).toContain('pulled.ts'));
  });

  it('after the watcher process is killed: a change with unknown paths, then the path of a file written later', { timeout: 60_000 }, async () => {
    const { watch, pids, started } = realWatch();
    const { svc, git, project, of } = await setup(['one'], watch);
    const p = project('main');
    await svc.setEnabled('@t/one', true, p.id);
    await until(() => expect([svc.host?.state('@t/one'), started()]).toEqual(['running', 1]));

    process.kill(pids[0]!, 'SIGKILL');
    // The loss and the restart report one each, in batches of their own: the wait between them is longer than a batch.
    const unknown = { projectId: p.id, paths: null };
    await until(() => expect(of('files')).toEqual([unknown, unknown]));
    expect(git.isWatching(p.path)).toBe(true);
    expect(pids).toHaveLength(2);

    writeFileSync(join(p.path, 'later.ts'), '');
    await until(() => expect(of('files')).toEqual([unknown, unknown, { projectId: p.id, paths: ['later.ts'] }]));
  });

  it('gives each extension its own storage folder', async () => {
    const { root, svc, of } = await setup(['one', 'two']);
    await svc.setEnabled('@t/one', true);
    await svc.setEnabled('@t/two', true);
    await until(() => expect([...of('activated'), ...of('activated', '@t/two')]).toHaveLength(2));
    const [one] = of('activated') as Array<{ storagePath: string }>;
    const [two] = of('activated', '@t/two') as Array<{ storagePath: string }>;
    expect(one!.storagePath).not.toBe(two!.storagePath);
    for (const [dir, name] of [[one!.storagePath, '@t/one'], [two!.storagePath, '@t/two']] as const) {
      expect(dir.startsWith(join(root, 'user-data', 'extension-data'))).toBe(true);
      expect(existsSync(dir)).toBe(true);
      expect(readFileSync(join(dir, 'own.txt'), 'utf8')).toBe(name); // written by its host code
    }
  });
});

describe('extension status (ctx.status)', () => {
  const cleanups: Array<() => unknown> = [];
  afterEach(async () => {
    for (const f of cleanups.splice(0).reverse()) await f();
  });
  const NAME = '@acme/spanner';
  type Changed = { extension: string; projectId?: string; builtin: boolean; status: { state: string; text: string } | null };

  /** The real service with a scripted host process; `@acme/spanner` is on for p1 and off for p2. */
  async function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'oide-ext-status-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const store = openStore(':memory:');
    cleanups.push(() => store.close());
    const projects = new Map(['p1', 'p2'].map((id) => [id, { id, name: `Project ${id}`, path: join(dir, id), trusted: true }]));
    const changes: Changed[] = [];
    const runs: Array<{ commandId: string; args: unknown[] }> = [];
    const host = { failActivation: false, exit: (_code: number) => {} };
    const forkHost = (): HostChild => {
      let toMain: (m: HostToMain) => void = () => {};
      const exits: Array<(code: number | null) => void> = [];
      const exit = (code: number) => exits.forEach((f) => f(code));
      host.exit = exit;
      return {
        onMessage: (cb) => void (toMain = cb),
        onExit: (cb) => void exits.push(cb),
        kill: () => exit(0),
        postMessage: (m: MainToHost) => {
          if (m.t === 'init') queueMicrotask(() => toMain(host.failActivation ? { t: 'activationFailed', error: 'no CLI' } : { t: 'activated', commands: ['spanner.retry'] }));
          else if (m.t === 'deactivate') queueMicrotask(() => exit(0));
          else if (m.t === 'run') {
            runs.push({ commandId: m.commandId, args: m.args });
            queueMicrotask(() => toMain({ t: 'result', reqId: m.reqId, ok: true, value: { message: 'Retried' } }));
          }
        },
      };
    };
    const service = new ExtensionsService({
      ctx: {
        userDataDir: dir,
        emit: (name: string, payload: unknown) => void (name === 'extensions.statusChanged' && changes.push(payload as Changed)),
        log: { debug() {}, info() {}, warn() {}, error() {} },
      } as unknown as MainContext,
      store,
      ...stores(store, { get: () => undefined, set: () => undefined, delete: () => undefined } as unknown as SecretStore),
      platform: { builtinExtensionDirs: [], openExternal: async () => undefined, forkHost } as unknown as Platform,
      projects: { get: (id: string) => projects.get(id), list: () => [...projects.values()], onListChanged: () => undefined } as unknown as ProjectsService,
      agents: { list: () => [], send: () => undefined },
      readArtifact: async () => Promise.reject(new Error('not used')),
    });
    cleanups.push(() => service.dispose());
    await service.start();
    const path = join(dir, 'spanner');
    mkdirSync(path);
    const contributes = { commands: [{ id: 'spanner.retry', title: 'Try again' }, { id: 'spanner.other', title: 'Other' }] };
    writeFileSync(join(path, 'package.json'), JSON.stringify({ name: NAME, version: '1.0.0', type: 'module', oide: { engine: '^1.0.0', displayName: 'Spanner', main: 'host.js', activation: ['onStartup'], contributes } }));
    writeFileSync(join(path, 'host.js'), '');
    const { id } = await service.addFromFolder(path, false);
    await service.registry.setEnabled(id, true, 'p1');
    const set = (status: Record<string, unknown>) => Promise.resolve(service.hostServices.setStatus(NAME, status));
    const retry = [{ command: 'spanner.retry', title: 'Try again' }];
    return { service, id, projects, changes, runs, host, set, retry };
  }

  it('keeps the latest status per project and overall, and emits only what changed', async () => {
    const { service, set, changes, retry } = await setup();
    await set({ state: 'ok', text: 'Ready' });
    await set({ projectId: 'p1', state: 'working', text: 'Indexing', progress: 0.4123 });
    await set({ projectId: 'p1', state: 'working', text: 'Indexing', progress: 0.4149 });
    await set({ projectId: 'p1', state: 'error', text: 'Indexing failed', detail: 'No disk space', actions: retry });
    await set({ projectId: 'p1', state: 'error', text: 'Indexing failed', detail: 'No disk space', actions: retry });
    expect(changes.map((c) => c.status?.text)).toEqual(['Ready', 'Indexing', 'Indexing failed']);
    expect(changes[1]).toMatchObject({ extension: NAME, projectId: 'p1', builtin: false, status: { progress: 0.41 } });
    expect(service.statuses.list()).toMatchObject([
      { extension: NAME, state: 'ok', text: 'Ready' },
      { extension: NAME, projectId: 'p1', state: 'error', detail: 'No disk space', actions: retry },
    ]);
    await service.hostServices.clearStatus(NAME, 'p1');
    expect(service.statuses.list()).toHaveLength(1);
    expect(changes.at(-1)).toMatchObject({ projectId: 'p1', status: null });
  });

  it('marks an error from before any window read the list, for the first window only', async () => {
    const { service, set } = await setup();
    await set({ state: 'error', text: 'No CLI' });
    expect(service.statuses.list()[0]?.unseen).toBe(true);
    expect(service.statuses.list()[0]?.unseen).toBeUndefined();
    await set({ state: 'error', text: 'Still no CLI' });
    expect(service.statuses.list()[0]?.unseen).toBeUndefined();
  });

  it('refuses a status for a project where the extension is off, or that oIDE does not have', async () => {
    const { service, set, changes } = await setup();
    await expect(set({ projectId: 'p2', state: 'working', text: 'Indexing' })).rejects.toThrow(/not on for this project/);
    await expect(set({ projectId: 'nope', state: 'working', text: 'Indexing' })).rejects.toThrow(/not on for this project/);
    expect(service.statuses.list()).toEqual([]);
    expect(changes).toEqual([]);
  });

  it('refuses text that is missing or too long, a progress outside 0 to 1, and commands that are not its own', async () => {
    const { service, set, retry } = await setup();
    await expect(set({ state: 'ok' })).rejects.toThrow(/status text/);
    await expect(set({ state: 'ok', text: 'x'.repeat(201) })).rejects.toThrow(/status text/);
    await expect(set({ state: 'ok', text: 'x', detail: 'x'.repeat(2001) })).rejects.toThrow(/status detail/);
    await expect(set({ state: 'busy', text: 'x' })).rejects.toThrow(/status state/);
    await expect(set({ state: 'working', text: 'x', progress: 1.2 })).rejects.toThrow(/status progress/);
    await expect(set({ state: 'error', text: 'x', actions: [...retry, ...retry, ...retry, ...retry] })).rejects.toThrow(/status actions/);
    await expect(set({ state: 'error', text: 'x', actions: [{ command: 'git.push', title: 'Push' }] })).rejects.toThrow(/not a command of/);
    await expect(set({ state: 'error', text: 'x', actions: [{ command: RESTART_HOST, title: 'Restart' }] })).rejects.toThrow(/not a command of/);
    expect(service.statuses.list()).toEqual([]);
  });

  it('turning the extension off clears its statuses, also one set at the same moment', async () => {
    const { service, id, set, changes } = await setup();
    await service.registry.setEnabled(id, true, 'p2');
    await set({ state: 'ok', text: 'Ready' });
    await set({ projectId: 'p1', state: 'working', text: 'Indexing' });
    await set({ projectId: 'p2', state: 'working', text: 'Indexing' });
    await service.registry.setEnabled(id, false, 'p2');
    await vi.waitFor(() => expect(service.statuses.list().map((s) => s.projectId)).toEqual([undefined, 'p1']));

    const late = set({ projectId: 'p1', state: 'working', text: 'Still indexing' }).catch(() => undefined);
    await service.registry.setEnabled(id, false);
    await late;
    await vi.waitFor(() => expect(service.statuses.list()).toEqual([]));
    expect(changes.at(-1)?.status).toBeNull();
    await expect(set({ state: 'ok', text: 'Ready' })).rejects.toThrow(/is off/);
  });

  it('removing a project clears its statuses and refuses new ones while the removal runs', async () => {
    const { service, set } = await setup();
    await set({ projectId: 'p1', state: 'working', text: 'Indexing' });
    await service.statuses.projectRemoved('p1');
    expect(service.statuses.list()).toEqual([]);
    await expect(set({ projectId: 'p1', state: 'working', text: 'Indexing' })).rejects.toThrow(/not on for this project/);
  });

  it('runs an action the current status offers, with the project from main’s own list, and refuses any other', async () => {
    const { service, set, runs, projects, retry } = await setup();
    await set({ projectId: 'p1', state: 'error', text: 'Indexing failed', actions: retry });
    await expect(service.statuses.runAction(NAME, 'p1', 'spanner.retry')).resolves.toEqual({ message: 'Retried' });
    expect(runs).toEqual([{ commandId: 'spanner.retry', args: [{ projectId: 'p1', projectPath: projects.get('p1')!.path, projectName: 'Project p1' }] }]);

    // Its own command, but not offered; offered for the project, not overall; no longer offered.
    await expect(service.statuses.runAction(NAME, 'p1', 'spanner.other')).rejects.toMatchObject({ code: 'not_found' });
    await expect(service.statuses.runAction(NAME, undefined, 'spanner.retry')).rejects.toMatchObject({ code: 'not_found' });
    await set({ projectId: 'p1', state: 'ok', text: 'Indexed' });
    await expect(service.statuses.runAction(NAME, 'p1', 'spanner.retry')).rejects.toMatchObject({ code: 'not_found' });
    expect(runs).toHaveLength(1);
  });

  it('host code that fails for good shows as one error with Restart, and a restart that works clears it', async () => {
    const { service, set, host } = await setup();
    await service.host!.activate('onStartup');
    await set({ projectId: 'p1', state: 'working', text: 'Indexing' });
    host.failActivation = true;
    await service.host!.restart(NAME).catch(() => undefined);
    await vi.waitFor(() =>
      expect(service.statuses.list()).toMatchObject([{ extension: NAME, state: 'error', text: 'Stopped after an error', detail: 'no CLI', actions: [{ command: RESTART_HOST, title: 'Restart' }] }]),
    );
    await expect(set({ state: 'ok', text: 'Fine' })).rejects.toThrow(/host stopped/);
    host.failActivation = false;
    await service.statuses.runAction(NAME, undefined, RESTART_HOST);
    await vi.waitFor(() => expect(service.statuses.list()).toEqual([]));
    expect(service.host!.state(NAME)).toBe('running');
  });

  it('a crash ends the work in progress but keeps the other statuses', async () => {
    const { service, set, host } = await setup();
    await service.host!.activate('onStartup');
    await set({ state: 'attention', text: 'Sign in' });
    await set({ projectId: 'p1', state: 'working', text: 'Indexing' });
    host.exit(7);
    await vi.waitFor(() => expect(service.statuses.list().map((s) => s.text)).toEqual(['Sign in']));
  });
});
