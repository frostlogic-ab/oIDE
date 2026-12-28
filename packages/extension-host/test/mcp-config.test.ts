import path from 'node:path';
import { CustomServer, ExtensionManifest, type InstalledExtension } from '@oide/protocol';
import { describe, expect, it } from 'vitest';
import { buildMcpConfig, mcpConfigFile, mcpToolName, resolveAgentMcpConfig, secretEnvName, usesStoredSecret } from '../src/mcp-config.js';
import { resolveManifest } from '../src/manifest.js';
import { lockableSecrets, memorySecrets, samplePkg } from './helpers.js';

const dir = path.resolve('/ext/sample');
const manifest = ExtensionManifest.parse(samplePkg());
const loaded = resolveManifest(dir, manifest, false);
const record = (over: Partial<InstalledExtension> = {}): InstalledExtension => ({
  id: manifest.name,
  name: manifest.name,
  version: manifest.version,
  displayName: 'Sample',
  source: 'marketplace',
  path: dir,
  enabledProjects: ['p1'],
  enabledGlobally: false,
  disabledProjects: [],
  disabledTools: [],
  reviewed: true,
  devMode: false,
  manifest,
  ...over,
});

const custom = (over: Record<string, unknown>) => CustomServer.parse({ id: 'c1', name: 'metrics', route: 'url', savedTo: 'my-settings', allProjects: true, ...over });

describe('mcpToolName', () => {
  it('builds mcp__server__tool with CLI-safe characters', () => {
    expect(mcpToolName('postgres', 'db.schema')).toBe('mcp__postgres__db_schema');
    expect(mcpToolName('browser-preview', 'preview_url')).toBe('mcp__browser-preview__preview_url');
  });
});

describe('buildMcpConfig', () => {
  it('pre-allows read tools, never ask tools, and disallows turned-off tools', () => {
    const cfg = buildMcpConfig({
      projectId: 'p1',
      extensions: [{ record: record(), loaded }],
      customServers: [
        custom({
          transport: { kind: 'http', url: 'https://mcp.example.com/mcp' },
          tools: [
            { name: 'metrics.query', risk: 'read' },
            { name: 'alerts.silence', risk: 'ask' },
            { name: 'metrics.export', risk: 'read', enabled: false },
          ],
        }),
      ],
    });
    expect(cfg.mcpServers['sample']).toEqual({ type: 'stdio', command: 'node', args: [path.join(dir, 'dist', 'mcp.js')], cwd: dir });
    expect(cfg.mcpServers['metrics']).toEqual({ type: 'http', url: 'https://mcp.example.com/mcp' });
    expect(cfg.allowedTools).toEqual(['mcp__metrics__metrics_query', 'mcp__sample__db_schema']);
    expect(cfg.disallowedTools).toEqual(['mcp__metrics__metrics_export']);
    expect(cfg.allowedTools.some((t) => t.includes('db_write') || t.includes('alerts_silence'))).toBe(false);
  });

  it('applies per-extension turned-off tools, even read ones', () => {
    const cfg = buildMcpConfig({ projectId: 'p1', extensions: [{ record: record({ disabledTools: ['mcp__sample__db_schema'] }), loaded }], customServers: [] });
    expect(cfg.allowedTools).toEqual([]);
    expect(cfg.disallowedTools).toEqual(['mcp__sample__db_schema']);
  });

  it('only includes custom servers for their projects', () => {
    const s = custom({ allProjects: false, projects: ['p2'], transport: { kind: 'http', url: 'https://x.example/mcp' }, tools: [{ name: 't', risk: 'read' }] });
    expect(Object.keys(buildMcpConfig({ projectId: 'p1', extensions: [], customServers: [s] }).mcpServers)).toEqual([]);
    expect(Object.keys(buildMcpConfig({ projectId: 'p2', extensions: [], customServers: [s] }).mcpServers)).toEqual(['metrics']);
  });

  it('routes token-backed remote servers through the proxy with the agent secret', () => {
    const s = custom({ transport: { kind: 'http', url: 'https://wiki.example/mcp', auth: 'oauth' } });
    const cfg = buildMcpConfig({ projectId: 'p1', extensions: [], customServers: [s], proxy: { urlFor: (n) => `http://127.0.0.1:4555/mcp/${n}`, headerName: 'x-oide-agent-secret', agentSecret: 'S' } });
    expect(cfg.mcpServers['metrics']).toEqual({ type: 'http', url: 'http://127.0.0.1:4555/mcp/metrics', headers: { 'x-oide-agent-secret': 'S' } });
    const noProxy = buildMcpConfig({ projectId: 'p1', extensions: [], customServers: [s] });
    expect(noProxy.mcpServers['metrics']).toBeUndefined();
    expect(noProxy.warnings[0]).toMatch(/proxy/);
  });

  it('uses ${VAR} placeholders for secrets and returns values as env only', async () => {
    const s = custom({ name: 'local-search', route: 'command', transport: { kind: 'stdio', command: 'npx', args: ['-y', 'x'], envKeys: ['SEARCH_API_KEY'] } });
    const secrets = memorySecrets();
    await secrets.set('custom/c1/env/SEARCH_API_KEY', 'k3y');
    const cfg = await resolveAgentMcpConfig({ projectId: 'p1', extensions: [], customServers: [s], secretStore: secrets });
    const v = secretEnvName('local-search', 'SEARCH_API_KEY');
    expect(v).toBe('OIDE_MCP_LOCAL_SEARCH_SEARCH_API_KEY');
    expect(cfg.mcpServers['local-search']).toEqual({ type: 'stdio', command: 'npx', args: ['-y', 'x'], env: { SEARCH_API_KEY: `\${${v}}` } });
    expect(cfg.env).toEqual({ [v]: 'k3y' });
    expect(mcpConfigFile(cfg)).not.toContain('k3y');
  });

  describe('a command taken from a setting (${setting:<key>})', () => {
    const withSetting = (decl: Record<string, unknown>) => {
      const m = ExtensionManifest.parse(
        samplePkg({}, { mcpServers: { tool: { command: '${setting:tool.path}', args: ['serve'], tools: { q: { risk: 'read' } } } }, contributes: { settings: { 'tool.path': { type: 'string', ...decl } } } }),
      );
      return { record: record({ manifest: m }), loaded: resolveManifest(dir, m, false) };
    };

    it('uses the stored value, else the declared default', () => {
      const ext = withSetting({ default: 'tool' });
      const stored = buildMcpConfig({ projectId: 'p1', extensions: [ext], customServers: [], extensionSettings: { [manifest.name]: { 'tool.path': ' /opt/tool/bin/tool ' } } });
      expect(stored.mcpServers['tool']).toEqual({ type: 'stdio', command: '/opt/tool/bin/tool', args: ['serve'], cwd: dir });
      expect(stored.allowedTools).toEqual(['mcp__tool__q']);
      for (const value of [undefined, '', '  ', 3]) {
        const def = buildMcpConfig({ projectId: 'p1', extensions: [ext], customServers: [], extensionSettings: { [manifest.name]: { 'tool.path': value } } });
        expect(def.mcpServers['tool']).toMatchObject({ command: 'tool' });
      }
    });

    it('skips the server with a warning when the setting has no value and no default', () => {
      const cfg = buildMcpConfig({ projectId: 'p1', extensions: [withSetting({})], customServers: [] });
      expect(cfg.mcpServers).toEqual({});
      expect(cfg.allowedTools).toEqual([]);
      expect(cfg.warnings[0]).toMatch(/tool\.path.*no value; skipped/);
    });

    it('refuses a stored relative path (it would resolve in the agent worktree) rather than fall back', () => {
      const cfg = buildMcpConfig({ projectId: 'p1', extensions: [withSetting({ default: 'tool' })], customServers: [], extensionSettings: { [manifest.name]: { 'tool.path': 'bin/tool' } } });
      expect(cfg.mcpServers).toEqual({});
      expect(cfg.warnings[0]).toMatch(/not a program name or an absolute path; skipped/);
    });

    it('never fills a command from a secret setting', () => {
      const ext = withSetting({ default: 'tool' });
      const m = { ...ext.record.manifest, oide: { ...ext.record.manifest.oide, contributes: { ...ext.record.manifest.oide.contributes, settings: { 'tool.path': { type: 'string' as const, secret: true } } } } };
      const cfg = buildMcpConfig({ projectId: 'p1', extensions: [{ record: record({ manifest: m }), loaded: ext.loaded }], customServers: [], extensionSettings: { [manifest.name]: { 'tool.path': 's3cret' } } });
      expect(cfg.mcpServers).toEqual({});
      expect(mcpConfigFile(cfg)).not.toContain('s3cret');
    });

    it('resolveAgentMcpConfig reads the named setting through settingsGet', async () => {
      const asked: string[] = [];
      const cfg = await resolveAgentMcpConfig({
        projectId: 'p1',
        extensions: [withSetting({ default: 'tool' }), { record: record(), loaded }],
        customServers: [],
        secretStore: memorySecrets(),
        settingsGet: async (ext, key) => {
          asked.push(`${ext}:${key}`);
          return 'C:\\Tools\\tool.exe';
        },
      });
      expect(asked).toEqual([`${manifest.name}:tool.path`]);
      expect(cfg.mcpServers['tool']).toMatchObject({ command: 'C:\\Tools\\tool.exe' });
    });
  });

  describe('the project folder (${project.path})', () => {
    const withServer = (server: Record<string, unknown>, over: Partial<InstalledExtension> = {}) => {
      const m = ExtensionManifest.parse(samplePkg({}, { mcpServers: { index: { command: 'tool', tools: { q: { risk: 'read' } }, ...server } } }));
      return { record: record({ manifest: m, ...over }), loaded: resolveManifest(dir, m, false) };
    };
    const ext = withServer({ args: ['serve', '--path', '${project.path}', '${HOME}', '--flag=1'], env: { ROOT: '${project.path}', OTHER: '${HOME}/x' } });
    const build = (projectPath?: string) => buildMcpConfig({ projectId: 'p1', ...(projectPath === undefined ? {} : { projectPath }), extensions: [ext], customServers: [] });

    it('becomes the main checkout in args and env, whatever characters it has; everything else is untouched', () => {
      for (const p of ['/repos/shop', 'C:\\Users\\A B\\R&D 100%\\shop', '/repos/%PATH%/a&b', '/repos/${x}/$&/$1', '/repos/${project.path}', '${project.path}/shop']) {
        expect(build(p).mcpServers['index']).toEqual({
          type: 'stdio',
          command: 'tool',
          args: ['serve', '--path', p, '${HOME}', '--flag=1'],
          env: { ROOT: p, OTHER: '${HOME}/x' },
          cwd: dir,
        });
      }
      // The loaded manifest keeps the placeholder: the next agent may be in another project.
      expect(ext.loaded.mcpServers['index']?.args[2]).toBe('${project.path}');
      expect(ext.loaded.mcpServers['index']?.env['ROOT']).toBe('${project.path}');
    });

    it('leaves the server out with a warning when the folder is not known; a server that does not use it stays', () => {
      const cfg = build();
      expect(cfg.mcpServers).toEqual({});
      expect(cfg.allowedTools).toEqual([]);
      expect(cfg.warnings[0]).toMatch(/"index" needs the project's folder.*skipped/);
      expect(Object.keys(buildMcpConfig({ projectId: 'p1', extensions: [withServer({ args: ['serve'] })], customServers: [] }).mcpServers)).toEqual(['index']);
    });

    it('returns the instructions of a built-in server in the config, and ignores those of any other source with a warning', () => {
      const instructions = 'Use the index first.';
      const cfg = (source: InstalledExtension['source'], server: Record<string, unknown> = {}) =>
        buildMcpConfig({ projectId: 'p1', extensions: [withServer({ instructions, ...server }, { source })], customServers: [] });
      expect(cfg('builtin')).toMatchObject({ instructions: [{ server: 'index', text: instructions }], warnings: [] });
      for (const source of ['folder', 'git', 'marketplace'] as const) {
        const other = cfg(source);
        expect(other.instructions).toEqual([]);
        expect(Object.keys(other.mcpServers)).toEqual(['index']);
        expect(other.warnings).toEqual([expect.stringMatching(/instructions of MCP server "index" are ignored: only built-in/)]);
      }
      // A server that is left out of the config brings no instructions.
      expect(cfg('builtin', { args: ['${project.path}'] }).instructions).toEqual([]);
      expect(buildMcpConfig({ projectId: 'p1', extensions: [], customServers: [] }).instructions).toEqual([]);
    });

    it('sets alwaysLoad on a built-in server that asks for it, and ignores it for any other source with a warning', () => {
      const cfg = (source: InstalledExtension['source'], server: Record<string, unknown> = { alwaysLoad: true }) =>
        buildMcpConfig({ projectId: 'p1', extensions: [withServer(server, { source })], customServers: [custom({ transport: { kind: 'stdio', command: 'node', args: [], envKeys: [] } })] });
      const builtin = cfg('builtin');
      expect(builtin.mcpServers['index']).toMatchObject({ alwaysLoad: true });
      expect(Object.values(builtin.mcpServers).filter((s) => 'alwaysLoad' in s)).toHaveLength(1);
      expect(builtin.warnings).toEqual([]);
      for (const server of [{}, { alwaysLoad: false }]) expect(cfg('builtin', server).mcpServers['index']).not.toHaveProperty('alwaysLoad');
      for (const source of ['folder', 'git', 'marketplace'] as const) {
        const other = cfg(source);
        expect(other.mcpServers['index']).toMatchObject({ command: 'tool' });
        expect(other.mcpServers['index']).not.toHaveProperty('alwaysLoad');
        expect(other.warnings).toEqual([expect.stringMatching(/alwaysLoad of MCP server "index" is ignored: only built-in/)]);
      }
    });
  });

  it('leaves .mcp.json servers to the CLI but still sets their lists and env, and skips them when untrusted', () => {
    const s = custom({ savedTo: 'project-mcp-json', transport: { kind: 'stdio', command: 'node', args: ['s.js'], envKeys: ['KEY'] }, tools: [{ name: 'q', risk: 'read' }] });
    const cfg = buildMcpConfig({ projectId: 'p1', extensions: [], customServers: [s], secrets: { c1: { KEY: 'v' } } });
    expect(cfg.mcpServers).toEqual({});
    expect(cfg.allowedTools).toEqual(['mcp__metrics__q']);
    expect(cfg.env).toEqual({ KEY: 'v' });
    const untrusted = buildMcpConfig({ projectId: 'p1', extensions: [], customServers: [s], secrets: { c1: { KEY: 'v' } }, projectTrusted: false });
    expect(untrusted.allowedTools).toEqual([]);
    expect(untrusted.env).toEqual({});
  });

  it('skips duplicate and reserved server names', () => {
    const s = custom({ name: 'sample', transport: { kind: 'http', url: 'https://x.example/mcp' } });
    const o = custom({ id: 'c2', name: 'oide', transport: { kind: 'http', url: 'https://y.example/mcp' } });
    const cfg = buildMcpConfig({ projectId: 'p1', extensions: [{ record: record(), loaded }], customServers: [s, o] });
    expect(Object.keys(cfg.mcpServers)).toEqual(['sample']);
    expect(cfg.warnings).toHaveLength(2);
  });
});

describe('secrets that can be locked', () => {
  const search = custom({ name: 'search', route: 'command', transport: { kind: 'stdio', command: 'npx', args: [], envKeys: ['KEY'] } });
  const plain = custom({ id: 'c2', name: 'plain', route: 'command', transport: { kind: 'stdio', command: 'npx', args: [], envKeys: [] } });
  const remote = (auth: 'none' | 'oauth' | 'header', over: Record<string, unknown> = {}) => custom({ transport: { kind: 'http', url: 'https://x.example/mcp', auth }, ...over });

  it('an agent gets the variable while unlocked, and no config without it while locked', async () => {
    const secrets = lockableSecrets();
    secrets.set('custom/c1/env/KEY', 'v');
    const resolve = (customServers: CustomServer[]) => resolveAgentMcpConfig({ projectId: 'p1', extensions: [], customServers, secretStore: secrets });
    expect((await resolve([search])).env).toEqual({ [secretEnvName('search', 'KEY')]: 'v' });
    secrets.lock();
    await expect(resolve([search])).rejects.toMatchObject({ code: 'locked' });
    expect(Object.keys((await resolve([plain])).mcpServers)).toEqual(['plain']);
    secrets.unlock();
    expect((await resolve([search])).env).toEqual({ [secretEnvName('search', 'KEY')]: 'v' });
  });

  it('an untrusted project asks for no variable of a server in its own file, so a lock does not matter there', async () => {
    const secrets = lockableSecrets();
    secrets.lock();
    const inFile = { ...search, savedTo: 'project-mcp-json' as const };
    const cfg = await resolveAgentMcpConfig({ projectId: 'p1', extensions: [], customServers: [inFile], secretStore: secrets, projectTrusted: false });
    expect(cfg.env).toEqual({});
  });

  it('usesStoredSecret: a variable or a sign-in, in a project that gets the server from oIDE', () => {
    const uses = (s: CustomServer, projectId = 'p1', trusted = true) => usesStoredSecret(s, projectId, trusted);
    expect([search, plain, remote('none'), remote('oauth'), remote('header')].map((s) => uses(s))).toEqual([true, false, false, true, true]);
    expect(uses({ ...search, allProjects: false, projects: ['p2'] })).toBe(false);
    expect(uses({ ...search, allProjects: false, projects: ['p2'] }, 'p2')).toBe(true);
    // In the project's own file: its variables still come from oIDE once the project is trusted, its sign-in never does.
    const inFile = { savedTo: 'project-mcp-json' as const };
    expect(uses({ ...search, ...inFile })).toBe(true);
    expect(uses({ ...search, ...inFile }, 'p1', false)).toBe(false);
    expect(uses(remote('oauth', inFile))).toBe(false);
  });
});
