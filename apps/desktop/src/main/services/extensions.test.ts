import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildAntigravityLaunch, buildCodexLaunch, buildLaunch } from '@oide/agent-core';
import { AgentSpec, CliInfo, CustomServer, ExtensionManifest, InstalledExtension } from '@oide/protocol';
import type { HostChild, HostToMain, MainToHost } from '@oide/extension-host';
import { openStore, type SecretStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { ExtensionsService, runProjectMenuCommand, type ProjectMenuCommandDeps } from './extensions.js';
import { RESTART_HOST } from './extension-status.js';
import type { Platform } from './platform.js';
import type { ProjectsService } from './projects.js';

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
      secrets: { get: () => undefined, set: () => undefined, delete: () => undefined } as unknown as SecretStore,
      platform: { builtinExtensionDirs: [resolve(import.meta.dirname, '../../../../../extensions')], openExternal: async () => undefined } as unknown as Platform,
      projects: { get: (id: string) => projects.get(id), list: () => [...projects.values()] } as unknown as ProjectsService,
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
    return { dir, store, service, agent, path };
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
    expect(args(first)).toEqual(['serve', '--mcp', '--path', path('p1')]);
    expect(args(second)).toEqual(args(first));
    expect(args(await agent('p2'))).toEqual(['serve', '--mcp', '--path', path('p2')]);
  });

  it('a main checkout with ${…} in its path goes in through a variable, so no CLI expands it', async () => {
    const { service, agent, path } = await setup();
    await service.registry.setEnabled(SPANNERCG, true);
    const cfg = await agent('p3');
    expect(args(cfg)).toEqual(['serve', '--mcp', '--path', '${OIDE_PROJECT_PATH}']);
    expect(cfg.env).toEqual({ OIDE_PROJECT_PATH: path('p3') });
    expect((await agent('p1')).env).toEqual({});
  });

  it('puts the instructions in the system prompt on every agent CLI where spannercg is on, and nowhere else', async () => {
    const { dir, store, service, agent } = await setup();
    await service.registry.setEnabled(SPANNERCG, true, 'p1');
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
      secrets: { get: () => undefined, set: () => undefined, delete: () => undefined } as unknown as SecretStore,
      platform: { builtinExtensionDirs: [], openExternal: async () => undefined, forkHost } as unknown as Platform,
      projects: { get: (id: string) => projects.get(id), list: () => [...projects.values()] } as unknown as ProjectsService,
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
