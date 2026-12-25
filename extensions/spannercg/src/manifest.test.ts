import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type BuildMcpConfigInput, buildMcpConfig, loadManifest, requireBundled } from '@oide/extension-host';
import { describe, expect, it } from 'vitest';
import { SETTINGS } from '../dist/cloud.js';
import { createInstaller } from '../dist/install.js';
import { PINNED, StandIn, standInContext } from './stand-in.test.helper.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Every tool `spannercg serve --mcp` defines (upstream src/mcp/tools.ts, 0.1.19). Upstream marks them
// all readOnlyHint: true; none writes or runs DDL/DML, so none is `ask`.
const TOOLS = [
  'spannercg_explore',
  'spannercg_list_repos',
  'spannercg_search',
  'spannercg_callers',
  'spannercg_callees',
  'spannercg_impact',
  'spannercg_node',
  'spannercg_status',
  'spannercg_files',
];

describe('spannercg extension', () => {
  it('has a valid manifest that ships off and needs nothing bundled', () => {
    const l = loadManifest(root);
    expect(requireBundled(l)).toEqual([]);
    expect(l.main).toBe(path.join(root, 'dist', 'host.js'));
    expect(l.manifest.name).toBe('@oide/ext-spannercg');
    expect(l.manifest.oide.displayName).toBe('spannercg');
    expect(l.manifest.oide.defaultEnabled).toBe(false);
    expect(l.manifest.oide.categories).toEqual(['agent-tools']);
    expect(l.manifest.oide.capabilities.spawn).toBe(true);
    expect(l.manifest.oide.capabilities.network).toContain('spanner.googleapis.com');
  });

  it("puts on the project right-click menu what fits the project's state", () => {
    const l = loadManifest(root);
    const { commands, menus } = l.manifest.oide.contributes;
    const items = (state: string) =>
      menus.filter((m) => m.context === 'project' && (!m.when || m.when.includes(state))).map((m) => commands.find((c) => c.id === m.command)?.title);
    expect(items('none')).toEqual(['Set up spannercg']);
    expect(items('busy')).toEqual(['Cancel spannercg job', 'spannercg status']);
    expect(items('ready')).toEqual(['Sync spannercg now', 'Rebuild spannercg index…', 'spannercg status', 'Remove spannercg index…']);
    expect(items('failed')).toEqual(['Set up spannercg', 'spannercg status']);
    expect(items('shared')).toEqual(['spannercg status']);
    // No other state, and red only where something is deleted.
    expect(new Set(menus.flatMap((m) => m.when))).toEqual(new Set(['none', 'busy', 'ready', 'failed', 'shared']));
    expect(menus.filter((m) => m.danger).map((m) => m.command)).toEqual(['spannercg.removeProject']);
    expect(l.activation).toEqual(['onStartup', ...commands.map((c) => `onCommand:${c.id}`)]);
  });

  // `--no-watch`: oIDE's own sync is the one thing that keeps the index up to date (ADR 0065, third amendment).
  it('starts the spannercg MCP server with the spannercg.path setting, without its own watcher, for the main checkout of the agent\'s project', () => {
    const s = loadManifest(root).mcpServers.spannercg;
    expect(s).toMatchObject({ command: 'spannercg', commandSetting: 'spannercg.path', args: ['serve', '--mcp', '--no-watch', '--path', '${project.path}'], env: {} });
  });

  it('tells agents to start with spannercg_explore, and that the index shows the main checkout, not their edits', () => {
    const text = loadManifest(root).mcpServers.spannercg?.instructions ?? '';
    expect(text).toMatch(/^\*\*Finding code in this project: start with spannercg\*\*\n\n/);
    expect(text).toMatch(/Before your first grep, find, ls, cat or file read for code, call `spannercg_explore`/);
    expect(text).toMatch(/shows the project's main checkout, not your edits or your branch's commits/);
    expect(text).toMatch(/paths are relative to the project's root/);
    expect(text).toMatch(/Read the file in your own working folder only right before you edit it/);
    expect(text).toMatch(/no project is loaded, call `spannercg_list_repos`/);
  });

  it('declares every upstream tool, each read-only', () => {
    const l = loadManifest(root);
    expect(l.tools.map((t) => t.tool)).toEqual(TOOLS);
    for (const t of l.tools) {
      expect(t.server).toBe('spannercg');
      expect(t.risk).toBe('read');
      expect(t.description).toBeTruthy();
    }
  });

  it('has a path setting, automatic sync that is on, a Cloud Spanner to fill in, and nothing secret', () => {
    const settings = loadManifest(root).manifest.oide.contributes.settings;
    expect(settings['spannercg.path']).toMatchObject({ type: 'string', default: 'spannercg', secret: false });
    expect(settings['spannercg.autoSync']).toMatchObject({ type: 'boolean', default: true, secret: false });
    // Names of a Google Cloud project, instance and database; a sign-in is never a setting.
    for (const key of Object.values(SETTINGS)) expect(settings[key]).toMatchObject({ type: 'string', default: '', secret: false });
    expect(Object.values(settings).some((s) => s.secret)).toBe(false);
  });

  it('gives an agent mcp__spannercg__* tools only where it is on', () => {
    const loaded = loadManifest(root);
    const record = { name: loaded.manifest.name, manifest: loaded.manifest, source: 'builtin', disabledTools: [] } as unknown as BuildMcpConfigInput['extensions'][number]['record'];
    const on = buildMcpConfig({ projectId: 'p', projectPath: '/repos/shop', extensions: [{ record, loaded }], customServers: [] });
    expect(on.mcpServers.spannercg).toMatchObject({ type: 'stdio', command: 'spannercg', args: ['serve', '--mcp', '--no-watch', '--path', '/repos/shop'] });
    expect(on.instructions.map((i) => i.server)).toEqual(['spannercg']);
    expect(on.allowedTools).toEqual(TOOLS.map((t) => `mcp__spannercg__${t}`).sort());
    const off = buildMcpConfig({ projectId: 'p', extensions: [], customServers: [] });
    expect(off.mcpServers.spannercg).toBeUndefined();
    // spannercg.path unset: `spannercg` from PATH; set: that program.
    const custom = buildMcpConfig({ projectId: 'p', projectPath: '/repos/shop', extensions: [{ record, loaded }], customServers: [], extensionSettings: { [loaded.manifest.name]: { 'spannercg.path': '/opt/spannercg/bin/spannercg' } } });
    expect(custom.mcpServers.spannercg).toMatchObject({ command: '/opt/spannercg/bin/spannercg', args: ['serve', '--mcp', '--no-watch', '--path', '/repos/shop'] });
  });

  it('starts the installed program for a new agent after an install', { timeout: 60_000 }, async () => {
    const s = new StandIn();
    try {
      const c = standInContext(s.storagePath);
      await createInstaller(c.ctx, { env: s.env }).start();
      const loaded = loadManifest(root);
      const record = { name: loaded.manifest.name, manifest: loaded.manifest, source: 'builtin', disabledTools: [] } as unknown as BuildMcpConfigInput['extensions'][number]['record'];
      const cfg = buildMcpConfig({ projectId: 'p', projectPath: '/repos/shop', extensions: [{ record, loaded }], customServers: [], extensionSettings: { [loaded.manifest.name]: Object.fromEntries(c.settings) } });
      const server = cfg.mcpServers.spannercg;
      if (server?.type !== 'stdio') throw new Error('no stdio server');
      expect(server.command).toBe(s.own());
      expect(s.output(server.command, ['--version'])).toBe(PINNED);
    } finally {
      s.dispose();
    }
  });
});
