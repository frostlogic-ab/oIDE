import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { commandSettingValue, effectiveMcpCommand, ENGINE_VERSION, loadManifest, ManifestError, parseManifest } from '../src/manifest.js';
import { compareVersions, satisfies } from '../src/semver.js';
import { samplePkg, tempDir } from './helpers.js';

let cleanups: Array<() => void> = [];
afterEach(() => {
  for (const c of cleanups) c();
  cleanups = [];
});

function pkgDir(pkg: Record<string, unknown>, files: Record<string, string> = { 'dist/host.js': '', 'dist/mcp.js': '', 'dist/panel.html': '' }): string {
  const t = tempDir();
  cleanups.push(t.cleanup);
  writeFileSync(path.join(t.dir, 'package.json'), JSON.stringify(pkg));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(t.dir, p)), { recursive: true });
    writeFileSync(path.join(t.dir, p), body);
  }
  return t.dir;
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof ManifestError ? e.code : 'other';
  }
  return undefined;
}

describe('oide.defaultEnabled', () => {
  it('defaults to true when the manifest omits it', () => {
    expect(parseManifest(samplePkg()).oide.defaultEnabled).toBe(true);
    expect(parseManifest(samplePkg({}, { defaultEnabled: false })).oide.defaultEnabled).toBe(false);
  });

  it('refuses a non-boolean value, naming the field', () => {
    expect(() => parseManifest(samplePkg({}, { defaultEnabled: 'no' }))).toThrow(/oide\.defaultEnabled/);
  });
});

describe('loadManifest', () => {
  it('loads a valid manifest and resolves paths inside the package', () => {
    const dir = pkgDir(samplePkg());
    const l = loadManifest(dir);
    expect(l.main).toBe(path.join(dir, 'dist', 'host.js'));
    expect(l.panels[0]?.entry).toBe(path.join(dir, 'dist', 'panel.html'));
    expect(l.mcpServers['sample']?.args).toEqual([path.join(dir, 'dist', 'mcp.js')]);
    expect(l.mcpServers['sample']?.command).toBe('node');
    expect(l.activation).toEqual(['onAgentSpawn', 'onCommand:sample.hello']);
    expect(l.tools.map((t) => `${t.tool}:${t.risk}`)).toEqual(['db.schema:read', 'db.write:ask']);
  });

  it('API 1.1.0 still loads an extension written for ^1.0.0, and 1.1.0 can be asked for', () => {
    expect(ENGINE_VERSION).toBe('1.1.0');
    expect(loadManifest(pkgDir(samplePkg({}, { engine: '^1.0.0' }))).manifest.oide.engine).toBe('^1.0.0');
    expect(loadManifest(pkgDir(samplePkg({}, { engine: '^1.1.0' }))).manifest.oide.engine).toBe('^1.1.0');
    expect(codeOf(() => loadManifest(pkgDir(samplePkg({}, { engine: '^1.2.0' }))))).toBe('engine');
  });

  it('rejects a main that escapes the package', () => {
    expect(codeOf(() => loadManifest(pkgDir(samplePkg({}, { main: '../outside.js' }))))).toBe('path-escape');
    expect(codeOf(() => loadManifest(pkgDir(samplePkg({}, { main: 'dist/../../outside.js' }))))).toBe('path-escape');
  });

  it('rejects absolute paths', () => {
    expect(codeOf(() => loadManifest(pkgDir(samplePkg({}, { main: '/etc/passwd' }))))).toBe('path-escape');
    expect(codeOf(() => loadManifest(pkgDir(samplePkg({}, { main: 'C:\\Windows\\x.js' }))))).toBe('path-escape');
  });

  it('rejects MCP server scripts and panel entries outside the package', () => {
    const mcp = samplePkg({}, { mcpServers: { s: { command: 'node', args: ['../../evil.js'], tools: {} } } });
    expect(codeOf(() => loadManifest(pkgDir(mcp)))).toBe('path-escape');
    const panel = samplePkg({}, { contributes: { panels: [{ id: 'p', title: 'P', entry: '../x.html' }] } });
    expect(codeOf(() => loadManifest(pkgDir(panel)))).toBe('path-escape');
    const cmd = samplePkg({}, { mcpServers: { s: { command: '../bin/run', args: [], tools: {} } } });
    expect(codeOf(() => loadManifest(pkgDir(cmd)))).toBe('path-escape');
  });

  it('rejects a symlink that points outside', () => {
    const outside = tempDir();
    cleanups.push(outside.cleanup);
    writeFileSync(path.join(outside.dir, 'evil.js'), '');
    const dir = pkgDir(samplePkg({}, { main: 'dist/link.js' }), { 'dist/mcp.js': '', 'dist/panel.html': '' });
    try {
      symlinkSync(path.join(outside.dir, 'evil.js'), path.join(dir, 'dist', 'link.js'), 'file');
    } catch {
      return; // symlinks need extra rights on some Windows setups
    }
    expect(codeOf(() => loadManifest(dir))).toBe('path-escape');
  });

  it('requires referenced files to exist', () => {
    expect(codeOf(() => loadManifest(pkgDir(samplePkg(), { 'dist/mcp.js': '', 'dist/panel.html': '' })))).toBe('missing-file');
  });

  it('checks the engine range', () => {
    expect(codeOf(() => parseManifest(samplePkg({}, { engine: '^2.0.0' })))).toBe('engine');
    expect(codeOf(() => parseManifest(samplePkg({}, { engine: '>=0.9.0 <2' })))).toBeUndefined();
  });

  it('rejects schema problems, bad server names and unknown activation events', () => {
    expect(codeOf(() => parseManifest({ name: 'x', version: '1.0.0' }))).toBe('schema');
    expect(codeOf(() => parseManifest(samplePkg({ name: 'Bad Name' })))).toBe('schema');
    expect(codeOf(() => parseManifest(samplePkg({}, { mcpServers: { 'a b': { command: 'node', tools: {} } } })))).toBe('invalid');
    expect(codeOf(() => parseManifest(samplePkg({}, { activation: ['onBoot'] })))).toBe('invalid');
    expect(codeOf(() => parseManifest(samplePkg({ version: 'one' })))).toBe('invalid');
  });

  it('takes an MCP server command from a declared, non-secret string setting', () => {
    const pkg = (command: string, settings: Record<string, unknown>) =>
      samplePkg({}, { mcpServers: { s: { command, args: ['serve'], tools: {} } }, contributes: { settings } });
    const ok = loadManifest(pkgDir(pkg('${setting:tool.path}', { 'tool.path': { type: 'string', default: 'tool' } })));
    expect(ok.mcpServers['s']).toMatchObject({ command: 'tool', commandSetting: 'tool.path', args: ['serve'] });
    expect(loadManifest(pkgDir(samplePkg())).mcpServers['sample']?.commandSetting).toBeUndefined();
    expect(() => parseManifest(pkg('${setting:missing}', {}))).toThrow(/setting missing is not in oide\.contributes\.settings/);
    expect(() => parseManifest(pkg('${setting:k}', { k: { type: 'string', secret: true } }))).toThrow(/not secret/);
    expect(() => parseManifest(pkg('${setting:k}', { k: { type: 'number' } }))).toThrow(/must be a string setting/);
    expect(() => parseManifest(pkg('bin/${setting:k}', { k: { type: 'string' } }))).toThrow(/whole command/);
  });

  it('accepts ${project.path} as a whole MCP argument or env value and refuses any other project placeholder', () => {
    const pkg = (server: Record<string, unknown>) => samplePkg({}, { mcpServers: { s: { command: 'tool', tools: {}, ...server } } });
    const ok = loadManifest(pkgDir(pkg({ args: ['serve', '--path', '${project.path}', '${HOME}'], env: { ROOT: '${project.path}' }, instructions: ' Use it. ' })));
    expect(ok.mcpServers['s']).toMatchObject({ args: ['serve', '--path', '${project.path}', '${HOME}'], env: { ROOT: '${project.path}' }, instructions: 'Use it.' });
    expect(() => parseManifest(pkg({ args: ['serve', '${project.name}'] }))).toThrow('oide.mcpServers.s.args.1: unknown placeholder ${project.name}; the only project placeholder is ${project.path}');
    expect(() => parseManifest(pkg({ env: { ROOT: '${project.path:-/x}' } }))).toThrow('oide.mcpServers.s.env.ROOT: unknown placeholder ${project.path:-/x}');
    expect(() => parseManifest(pkg({ args: ['--path=${project.path}'] }))).toThrow('oide.mcpServers.s.args.0: ${project.path} must be the whole value');
    expect(() => parseManifest(pkg({ env: { ROOT: '${project.path}/src' } }))).toThrow(/env\.ROOT: .* must be the whole value/);
    expect(() => parseManifest(pkg({ command: '${project.path}/tool' }))).toThrow(/command: project placeholders work only in args and env/);
    expect(codeOf(() => parseManifest(pkg({ instructions: 'x'.repeat(2001) })))).toBe('schema');
  });

  it("checks a command setting's default like a fixed command: inside the package, made absolute", () => {
    const pkg = (def?: string) =>
      samplePkg({}, { mcpServers: { s: { command: '${setting:k}', args: [], tools: {} } }, contributes: { settings: { k: { type: 'string', ...(def === undefined ? {} : { default: def }) } } } });
    const dir = pkgDir(pkg('./bin/tool'));
    expect(loadManifest(dir).mcpServers['s']?.command).toBe(path.join(dir, 'bin', 'tool'));
    expect(codeOf(() => loadManifest(pkgDir(pkg('../../x'))))).toBe('path-escape');
    expect(codeOf(() => loadManifest(pkgDir(pkg('/usr/bin/x'))))).toBe('path-escape');
    expect(loadManifest(pkgDir(pkg())).mcpServers['s']?.command).toBe('');
  });

  it('commandSettingValue and effectiveMcpCommand accept a program name or an absolute path, never a relative path', () => {
    expect(commandSettingValue(' tool ')).toBe('tool');
    expect(commandSettingValue('/opt/tool')).toBe('/opt/tool');
    expect(commandSettingValue('D:\\tools\\tool.exe')).toBe('D:\\tools\\tool.exe');
    for (const v of ['./tool', 'bin/tool', '..\\tool', '', '  ', 3, null]) expect(commandSettingValue(v)).toBeUndefined();
    const server = { command: 'tool', commandSetting: 'k' };
    expect(effectiveMcpCommand(server, undefined)).toBe('tool');
    expect(effectiveMcpCommand(server, '/opt/x')).toBe('/opt/x');
    expect(effectiveMcpCommand(server, 'bin/x')).toBeUndefined();
    expect(effectiveMcpCommand({ command: '', commandSetting: 'k' })).toBeUndefined();
    expect(effectiveMcpCommand({ command: 'node' }, '/ignored')).toBe('node');
  });

  it('refuses a menu entry whose command is not in contributes.commands', () => {
    const contributes = (menus: unknown[]) => ({ contributes: { commands: [{ id: 'sample.hello', title: 'Hello' }], menus } });
    expect(parseManifest(samplePkg({}, contributes([{ command: 'sample.hello', context: 'project' }]))).oide.contributes.menus).toEqual([
      { command: 'sample.hello', context: 'project' },
    ]);
    let err: unknown;
    try {
      parseManifest(samplePkg({}, contributes([{ command: 'sample.missing', context: 'project' }])));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ManifestError);
    expect((err as ManifestError).code).toBe('invalid');
    expect((err as ManifestError).message).toContain('oide.contributes.menus: command sample.missing is not in oide.contributes.commands');
    expect(codeOf(() => parseManifest(samplePkg({}, contributes([{ command: 'sample.hello', context: 'agent' }]))))).toBe('schema');
    expect(parseManifest(samplePkg()).oide.contributes.menus).toEqual([]);
  });

  it('accepts state names and danger on a menu entry, and refuses a malformed `when` with a readable error', () => {
    const menu = (extra: Record<string, unknown>) => samplePkg({}, { contributes: { commands: [{ id: 'sample.hello', title: 'Hello' }], menus: [{ command: 'sample.hello', context: 'project', ...extra }] } });
    expect(parseManifest(menu({ when: ['none', 'index-failed'], danger: true })).oide.contributes.menus).toEqual([
      { command: 'sample.hello', context: 'project', when: ['none', 'index-failed'], danger: true },
    ]);
    const message = (when: unknown) => {
      try {
        parseManifest(menu({ when }));
      } catch (e) {
        expect(e).toBeInstanceOf(ManifestError);
        return (e as ManifestError).message;
      }
      return 'accepted';
    };
    for (const bad of ['', ' ', 'Ready', 'not ready', '1st', '-x', 'x-', 'a--b', 'a_b']) {
      expect(message(['none', bad])).toBe(
        'Invalid oide manifest: oide.contributes.menus.0.when.1: a state name is lower-case letters, digits and single dashes, and starts with a letter (for example "ready")',
      );
    }
    expect(message(['x'.repeat(41)])).toContain('oide.contributes.menus.0.when.0: a state name has at most 40 characters');
    expect(message([])).toContain('oide.contributes.menus.0.when: name at least one state');
    expect(message('none')).toContain('oide.contributes.menus.0.when: ');
    expect(message([3])).toContain('oide.contributes.menus.0.when.0: ');
  });

  it('reports a missing package.json', () => {
    const t = tempDir();
    cleanups.push(t.cleanup);
    expect(codeOf(() => loadManifest(t.dir))).toBe('not-found');
  });
});

describe('semver', () => {
  it('handles the common ranges', () => {
    expect(satisfies('1.0.0', '^1.0.0')).toBe(true);
    expect(satisfies('1.9.3', '^1.0.0')).toBe(true);
    expect(satisfies('2.0.0', '^1.0.0')).toBe(false);
    expect(satisfies('0.2.5', '^0.2.1')).toBe(true);
    expect(satisfies('0.3.0', '^0.2.1')).toBe(false);
    expect(satisfies('1.2.9', '~1.2.3')).toBe(true);
    expect(satisfies('1.3.0', '~1.2.3')).toBe(false);
    expect(satisfies('1.5.0', '>=1.2.0 <2.0.0')).toBe(true);
    expect(satisfies('1.5.0', '1.x')).toBe(true);
    expect(satisfies('3.0.0', '1.x || >=3')).toBe(true);
    expect(satisfies('1.0.0', '*')).toBe(true);
    expect(satisfies('1.2.3', '1.0.0 - 1.2.3')).toBe(true);
    expect(satisfies('2.0.0-beta.1', '^1.0.0')).toBe(false);
    expect(satisfies('2.0.0-beta.2', '>=2.0.0-beta.1')).toBe(true);
    expect(compareVersions('1.10.0', '1.9.0')).toBe(1);
    expect(compareVersions('1.0.0-alpha', '1.0.0')).toBe(-1);
  });
});
