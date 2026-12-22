import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentSpec, CustomServer, ExtensionManifest, InstalledExtension } from '@oide/protocol';
import { openStore, type SecretStore } from '@oide/store';
import type { MainContext } from '../context.js';
import { setConfirmOverride, type ConfirmOptions } from '../security/confirm.js';
import { ExtensionsService, runProjectMenuCommand, type ProjectMenuCommandDeps } from './extensions.js';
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
      secrets: {} as SecretStore,
      platform: { builtinExtensionDirs: [], openExternal: async (url: string) => void opened.push(url), ...platform } as unknown as Platform,
      projects: { get: () => undefined, list: () => [] } as unknown as ProjectsService,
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
    return { ui: service.hostServices, opened };
  }

  /** Dialogs that stay open until the test answers them. */
  function dialogs() {
    const shown: Array<{ opts: ConfirmOptions; answer: (ok: boolean) => void }> = [];
    setConfirmOverride((opts) => new Promise((answer) => shown.push({ opts, answer })));
    return shown;
  }
  const settle = () => new Promise((r) => setTimeout(r, 10));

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
