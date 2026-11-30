import { describe, expect, it } from 'vitest';
import { appDataLocation, collectDiagnostics, formatBytes, parseVersion, shellPathCheck, versionAtLeast, type DiagnosticsDeps } from './diagnostics.js';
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
