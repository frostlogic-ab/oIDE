import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { findExecutable, GhCli } from '@oide/git';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appDataLocation, collectDiagnostics, formatBytes, parseVersion, runVersion, shellPathCheck, versionAtLeast, type DiagnosticsDeps } from './diagnostics.js';
import { Redactor } from './redact.js';

const HOME = '/home/jane';
function deps(over: Partial<DiagnosticsDeps> = {}): DiagnosticsDeps {
  return {
    appVersion: '0.1.0',
    userDataDir: `${HOME}/.config/oIDE`,
    logsDir: `${HOME}/.config/oIDE/logs`,
    dbFile: `${HOME}/.config/oIDE/oide.db`,
    cli: async () => ({ found: true, path: `${HOME}/.local/bin/claude`, version: '2.1.325', inTestedRange: true, signedIn: 'yes', features: {} }),
    mcpPort: () => 51234,
    keychainAvailable: () => true,
    crashReportsEnabled: () => false,
    fileLoggingOk: () => true,
    redactor: new Redactor({ home: HOME, paths: { [`${HOME}/.config/oIDE`]: '<userData>' } }),
    homeRedactor: new Redactor({ home: HOME }),
    runVersion: async (tool) => ({ git: { path: '/usr/bin/git', output: 'git version 2.45.1' }, gh: null, node: { path: '/usr/bin/node', output: 'v22.11.0' } })[tool] ?? null,
    now: () => Date.UTC(2026, 10, 24),
    realpath: (p) => p,
    ...over,
  };
}

const byId = (d: Awaited<ReturnType<typeof collectDiagnostics>>, id: string) => d.checks.find((c) => c.id === id)!;

describe('diagnostics', () => {
  it('reports every check, redacted, with a copyable report', async () => {
    const d = await collectDiagnostics(deps());
    expect(d.checks.map((c) => c.id)).toEqual(['app', 'cli', 'git', 'gh', 'node', 'keychain', 'db', 'mcp', 'logs', 'crash', 'userData']);
    expect(byId(d, 'cli')).toMatchObject({ status: 'ok', value: '2.1.325 · ~/.local/bin/claude' });
    expect(byId(d, 'git')).toMatchObject({ status: 'ok', value: '2.45.1 · /usr/bin/git' });
    expect(byId(d, 'gh')).toMatchObject({ status: 'warn', value: 'Not found' });
    expect(byId(d, 'node').status).toBe('ok');
    expect(byId(d, 'db').value).toMatch(/^<userData>\/oide\.db · 0 B$/);
    expect(byId(d, 'mcp').value).toBe('127.0.0.1:51234');
    expect(byId(d, 'userData').value).toBe('~/.config/oIDE');
    expect(d.report).toContain('oIDE diagnostics · 2026-11-24');
    expect(d.report).toContain('[warn] GitHub CLI (gh): Not found');
    expect(d.report).not.toContain(HOME);
  });

  it('shows whether oIDE got the login shell PATH, before the CLI row', async () => {
    const d = await collectDiagnostics(deps({ shellPath: () => ({ outcome: 'added', added: 4, shell: 'zsh', ms: 380 }) }));
    expect(d.checks.map((c) => c.id).slice(0, 3)).toEqual(['app', 'shellPath', 'cli']);
    expect(byId(d, 'shellPath')).toMatchObject({ status: 'ok', value: 'From zsh (4 folders added)' });
    expect(d.report).toContain('[ok  ] Shell PATH: From zsh (4 folders added)');
    expect(shellPathCheck({ outcome: 'added', added: 1, shell: 'bash', ms: 1 }).value).toBe('From bash (1 folder added)');
    expect(shellPathCheck({ outcome: 'unchanged', added: 0, shell: 'fish', ms: 1 })).toMatchObject({ status: 'ok', value: 'Same as fish' });
    expect(shellPathCheck({ outcome: 'timeout', added: 0, shell: 'zsh', ms: 5000 })).toMatchObject({ status: 'warn', value: 'zsh did not answer within 5 s', detail: expect.stringMatching(/Settings › Claude Code/) });
    expect(shellPathCheck({ outcome: 'failed', added: 0, ms: 3 })).toMatchObject({ status: 'warn', value: 'Could not read the PATH of the login shell' });
    expect(shellPathCheck({ outcome: 'skipped', added: 0, ms: 0 }).status).toBe('info');
  });

  it('says when the Shell PATH is the one saved at the last start', () => {
    expect(shellPathCheck({ outcome: 'added', added: 9, shell: 'zsh', ms: 0, saved: true }).value).toBe('From zsh, saved at the last start (9 folders added)');
    expect(shellPathCheck({ outcome: 'timeout', added: 9, shell: 'zsh', ms: 5000, saved: true })).toMatchObject({
      status: 'warn',
      value: 'zsh did not answer within 5 s; using its PATH from the last start',
      detail: expect.stringMatching(/earlier start/),
    });
    expect(shellPathCheck({ outcome: 'failed', added: 0, shell: 'fish', ms: 3, saved: true }).value).toBe('Could not read the PATH of fish; using its PATH from the last start');
  });

  it('never prints an app data folder outside home as a raw path (custom or temp userData)', async () => {
    const userData = '/tmp/oide data ünï-x1';
    const d = await collectDiagnostics(
      deps({
        userDataDir: userData,
        logsDir: `${userData}/logs`,
        dbFile: `${userData}/oide.db`,
        redactor: new Redactor({ home: HOME, paths: { [userData]: '<userData>' } }),
      }),
    );
    expect(byId(d, 'userData')).toMatchObject({ value: '<userData>', detail: expect.stringMatching(/outside the home folder/i) });
    expect(byId(d, 'logs').value).toBe('<userData>/logs');
    expect(d.report).not.toContain(userData);
    expect(d.report).not.toContain('/tmp/');
  });

  it('expands a Windows 8.3 short home name before redacting the app data folder', () => {
    const home = 'C:\\Users\\Jane Doe';
    const short = 'C:\\Users\\JANEDO~1\\AppData\\Local\\Temp\\oide e2e data ünï-x1';
    const long = 'C:\\Users\\Jane Doe\\AppData\\Local\\Temp\\oide e2e data ünï-x1';
    const out = appDataLocation(short, new Redactor({ home }), (p) => (p === short ? long : p));
    expect(out).toEqual({ value: '~\\AppData\\Local\\Temp\\oide e2e data ünï-x1' });
    expect(JSON.stringify(out)).not.toContain('JANEDO~1');
    // A path that cannot be resolved (missing folder) is used as given: it does not match home.
    const unresolved = appDataLocation(short, new Redactor({ home }), () => {
      throw new Error('ENOENT');
    });
    expect(unresolved.value).toBe('<userData>');
  });

  it('fails git older than 2.38 (merge-tree --write-tree), a missing CLI and a dead MCP server', async () => {
    const d = await collectDiagnostics(
      deps({
        runVersion: async (t) => (t === 'git' ? { path: '/usr/bin/git', output: 'git version 2.34.1' } : null),
        cli: async () => ({ found: false, inTestedRange: false, signedIn: 'unknown', features: {} }),
        mcpPort: () => undefined,
        keychainAvailable: () => false,
      }),
    );
    expect(byId(d, 'git')).toMatchObject({ status: 'error' });
    expect(byId(d, 'git').detail).toMatch(/2\.38/);
    expect(byId(d, 'cli').status).toBe('error');
    expect(byId(d, 'mcp').status).toBe('error');
    expect(byId(d, 'keychain').status).toBe('warn');
    expect(byId(d, 'node').status).toBe('warn');
  });

  it('version helpers', () => {
    expect(parseVersion('git version 2.38.0.windows.1')).toEqual([2, 38, 0]);
    expect(parseVersion('v22.1')).toEqual([22, 1, 0]);
    expect(parseVersion('nope')).toBeNull();
    expect(versionAtLeast([2, 38, 0], [2, 38, 0])).toBe(true);
    expect(versionAtLeast([2, 37, 9], [2, 38, 0])).toBe(false);
    expect(versionAtLeast([3, 0, 0], [2, 38, 0])).toBe(true);
    expect(formatBytes(2048)).toBe('2.0 KB');
  });
});

describe('a tool installed while oIDE runs', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'oide-tools-'));
    vi.stubEnv('PATH', join(root, 'path'));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });
  /** A program `<root>/<folder>/<tool>` that runs `script`; returns its folder. */
  const program = (folder: string, tool: string, script: string) => {
    const dir = join(root, folder);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, tool), `#!/bin/sh\n${script}\n`);
    chmodSync(join(dir, tool), 0o755);
    return dir;
  };
  /** What Check again does in main, with `dirs` as the folders of the installers. */
  const check = (dirs: string[]) => collectDiagnostics(deps({ runVersion: (tool) => runVersion(tool, dirs) }));
  const path = () => process.env.PATH!.split(delimiter);

  it('git: the next check finds it where the installer put it, and puts it on PATH', async () => {
    vi.unstubAllEnvs();
    const dir = dirname(findExecutable('git')!);
    vi.stubEnv('PATH', join(root, 'path'));
    expect(byId(await check([]), 'git').value).toBe('Not found');
    expect(path()).toEqual([join(root, 'path')]);
    expect(byId(await check([join(root, 'none'), dir]), 'git')).toMatchObject({ status: 'ok', value: expect.stringMatching(/^\d+\.\d+/) });
    // First, and once however often it is checked: agents and terminals find it too.
    await check([dir]);
    expect(path()).toEqual([dir, join(root, 'path')]);
  });

  // The programs of these cases are shell scripts.
  describe.skipIf(process.platform === 'win32')('beside one that is no use', () => {
    it("git: takes the place of one that cannot run (macOS's placeholder) and of one that is too old", async () => {
      const dir = program('installed', 'git', 'echo git version 2.47.1');
      for (const script of ['echo xcode-select: note: no developer tools were found >&2; exit 1', 'echo git version 2.30.2']) {
        vi.stubEnv('PATH', program('path', 'git', script));
        expect(byId(await check([]), 'git').status).toBe('error');
        expect(byId(await check([dir]), 'git')).toMatchObject({ status: 'ok', value: `2.47.1 · ${join(dir, 'git')}` });
        expect(path()[0]).toBe(dir);
      }
    });

    it('git: leaves PATH alone when the one on it works, or the installed one is no better', async () => {
      const newer = program('newer', 'git', 'echo git version 2.50.0');
      const old = program('old', 'git', 'echo git version 2.31.0');
      const onPath = program('path', 'git', 'echo git version 2.47.1');
      expect(byId(await check([newer]), 'git').value).toBe(`2.47.1 · ${join(onPath, 'git')}`);
      program('path', 'git', 'echo git version 2.30.2');
      expect(byId(await check([old]), 'git').value).toBe(`2.30.2 · ${join(onPath, 'git')}`);
      expect(path()).toEqual([onPath]);
    });

    it('gh: found, last on PATH, and a gh service made before that asks it for its sign-in', async () => {
      const service = new GhCli();
      expect(await service.available()).toBe(false);
      const dir = program('installed', 'gh', 'echo gh version 2.60.0');
      expect(byId(await check([dir]), 'gh')).toMatchObject({ status: 'ok', value: `2.60.0 · ${join(dir, 'gh')}` });
      expect(path()).toEqual([join(root, 'path'), dir]);
      service.refresh();
      expect(await service.available()).toBe(true);
    });
  });
});
