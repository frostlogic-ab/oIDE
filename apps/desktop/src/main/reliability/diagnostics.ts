import { execFile } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { arch, platform, release } from 'node:os';
import { adoptToolDir, findExecutable, installedToolDir, toolInstallDirs, type InstallableTool } from '@oide/git';
import { MIN_GIT, TESTED_CLI_RANGE, type CliInfo, type DiagnosticCheck, type Diagnostics } from '@oide/protocol';
import { SHELL_PATH_TIMEOUT_MS, type ShellPathResult } from '../shell-path.js';
import { Redactor } from './redact.js';

/**
 * Startup diagnostics (Settings › Diagnostics). Every value is redacted (home → `~`, userData →
 * `<userData>`, no tokens), so the copyable report can go into a bug report as is. Tools are
 * resolved to absolute paths from PATH (never the cwd, SEC-01) and only asked for `--version`.
 */

export function parseVersion(s: string | undefined): [number, number, number] | null {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(s ?? '');
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

export function versionAtLeast(v: readonly number[], min: readonly number[]): boolean {
  for (let i = 0; i < Math.max(v.length, min.length); i++) {
    const a = v[i] ?? 0;
    const b = min[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

export type RunVersion = (tool: string) => Promise<{ path: string; output: string } | null>;

/** `<path> --version`, 5 s timeout; empty when it cannot run. */
async function askVersion(path: string | undefined): Promise<{ path: string; output: string } | null> {
  if (!path) return null;
  const output = await new Promise<string>((resolve) => {
    execFile(path, ['--version'], { timeout: 5000, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve(err && !stdout ? '' : `${stdout}${stderr}`.trim());
    });
  });
  return { path, output };
}

/** 0: not there or cannot run. 1: runs, but too old for oIDE. 2: usable. */
function usable(tool: InstallableTool, found: { output: string } | null): 0 | 1 | 2 {
  const v = parseVersion(found?.output);
  if (!v) return 0;
  return tool === 'git' && !versionAtLeast(v, MIN_GIT) ? 1 : 2;
}

/**
 * `<tool> --version` from an absolute PATH entry; null when not installed. A git or gh that is not usable may have
 * been installed since oIDE started, and this process's PATH does not say so: a better one where the installers put
 * it (`dirs`) is taken, and its folder goes on PATH for the rest of oIDE.
 */
export async function runVersion(tool: string, dirs?: readonly string[]): Promise<{ path: string; output: string } | null> {
  const found = await askVersion(findExecutable(tool));
  if ((tool !== 'git' && tool !== 'gh') || usable(tool, found) === 2) return found;
  const dir = installedToolDir(tool, dirs ?? toolInstallDirs(tool));
  const installed = dir ? await askVersion(findExecutable(tool, { env: { PATH: dir } })) : null;
  if (!dir || usable(tool, installed) <= usable(tool, found)) return found;
  adoptToolDir(tool, dir);
  return installed;
}

export interface DiagnosticsDeps {
  appVersion: string;
  userDataDir: string;
  logsDir: string;
  dbFile: string;
  cli(): Promise<CliInfo>;
  /** What startup did with the login shell's PATH (absent in plain-Node harnesses). */
  shellPath?(): ShellPathResult | undefined;
  mcpPort(): number | undefined;
  keychainAvailable(): boolean | undefined;
  crashReportsEnabled(): boolean;
  fileLoggingOk(): boolean;
  redactor: Redactor;
  /** Redacts only the home folder (default `new Redactor()`). */
  homeRedactor?: Redactor;
  runVersion?: RunVersion;
  now?: () => number;
  /** Long-name real path (default `fs.realpathSync.native`, which expands Windows 8.3 names). */
  realpath?: (p: string) => string;
}

function fileSize(p: string): number {
  try {
    return statSync(p).size;
  } catch {
    return 0;
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/**
 * The App data row: where app data lives, as `~/…` when it is inside the home folder. A folder
 * outside home (a custom user-data dir, a temp folder) is shown as `<userData>`: its raw path can
 * name a person, a machine or a project, and the report carries no raw paths. Windows 8.3 short
 * names (`C:\Users\JANEDO~1\…`, common under `%TEMP%`) are expanded first so they still match home.
 */
export function appDataLocation(userDataDir: string, home: Redactor, realpath: (p: string) => string = realpathSync.native): { value: string; detail?: string } {
  let long = userDataDir;
  try {
    long = realpath(userDataDir);
  } catch {
    // Missing or unreadable: use the path as given.
  }
  for (const p of [long, userDataDir]) {
    const shown = home.string(p);
    if (shown.startsWith('~')) return { value: shown };
  }
  return { value: '<userData>', detail: 'Outside the home folder; the path is left out of the report.' };
}

const NO_SHELL_PATH = 'Programs your shell adds to PATH (claude, gh, node, pnpm) may not be found by oIDE or its agents. Make your shell startup files faster, or set the CLI path in Settings › Claude Code.';
const OLD_SHELL_PATH = 'oIDE uses the PATH your shell gave at an earlier start. If you changed it since, make your shell startup files faster, or set the CLI path in Settings › Claude Code.';

/** The Shell PATH row: whether oIDE runs with the PATH a terminal has (an app opened from the Dock gets launchd's). */
export function shellPathCheck(sp: ShellPathResult): DiagnosticCheck {
  const base = { id: 'shellPath', label: 'Shell PATH' } as const;
  const shell = sp.shell ?? 'the login shell';
  const saved = sp.saved ? ', saved at the last start' : '';
  switch (sp.outcome) {
    case 'added':
      return {
        ...base,
        status: 'ok',
        value: `From ${shell}${saved} (${sp.added} ${sp.added === 1 ? 'folder' : 'folders'} added)`,
        detail: "oIDE was opened without your shell's PATH (from the Dock, Finder or a launcher), so it uses the one your login shell sets.",
      };
    case 'unchanged':
      return { ...base, status: 'ok', value: `Same as ${shell}${saved}` };
    case 'timeout':
      return { ...base, status: 'warn', value: `${shell} did not answer within ${SHELL_PATH_TIMEOUT_MS / 1000} s${sp.saved ? '; using its PATH from the last start' : ''}`, detail: sp.saved ? OLD_SHELL_PATH : NO_SHELL_PATH };
    case 'failed':
      return { ...base, status: 'warn', value: `Could not read the PATH of ${shell}${sp.saved ? '; using its PATH from the last start' : ''}`, detail: sp.saved ? OLD_SHELL_PATH : NO_SHELL_PATH };
    case 'skipped':
      return { ...base, status: 'info', value: 'As inherited', detail: 'The login shell is not asked on Windows or in development builds.' };
  }
}

export async function collectDiagnostics(d: DiagnosticsDeps): Promise<Diagnostics> {
  const r = (s: string) => d.redactor.string(s);
  const run: RunVersion = d.runVersion ?? ((tool) => runVersion(tool));
  const checks: DiagnosticCheck[] = [];
  const add = (c: DiagnosticCheck) => checks.push(c.detail === undefined ? { ...c, value: r(c.value) } : { ...c, value: r(c.value), detail: r(c.detail) });

  add({
    id: 'app',
    label: 'oIDE',
    status: 'info',
    value: `${d.appVersion} · Electron ${process.versions.electron ?? 'n/a'} · Node ${process.versions.node}`,
    detail: `${platform()} ${release()} ${arch()}`,
  });

  const [cli, git, gh, node] = await Promise.all([d.cli().catch(() => null), run('git').catch(() => null), run('gh').catch(() => null), run('node').catch(() => null)]);

  const sp = d.shellPath?.();
  if (sp) add(shellPathCheck(sp));

  if (!cli?.found) add({ id: 'cli', label: 'Claude Code CLI', status: 'error', value: 'Not found', detail: 'Install the Claude Code CLI or set its path in Settings › Claude Code.' });
  else
    add({
      id: 'cli',
      label: 'Claude Code CLI',
      status: cli.inTestedRange ? 'ok' : 'warn',
      value: `${cli.version ?? 'unknown version'}${cli.path ? ` · ${cli.path}` : ''}`,
      detail: cli.inTestedRange ? `In the tested range ${TESTED_CLI_RANGE.min} – ${TESTED_CLI_RANGE.max}.` : `Outside the tested range ${TESTED_CLI_RANGE.min} – ${TESTED_CLI_RANGE.max}; some controls may not work.`,
    });

  const gv = parseVersion(git?.output);
  if (!git) add({ id: 'git', label: 'git', status: 'error', value: 'Not found', detail: 'oIDE needs git on PATH for projects and worktrees.' });
  else
    add({
      id: 'git',
      label: 'git',
      status: gv && versionAtLeast(gv, MIN_GIT) ? 'ok' : 'error',
      value: `${gv ? gv.join('.') : git.output || 'unknown version'} · ${git.path}`,
      detail: gv && versionAtLeast(gv, MIN_GIT) ? 'merge-tree --write-tree available (2.38 or newer).' : `git ${MIN_GIT.join('.')} or newer is needed for overlap checks and merge previews (merge-tree --write-tree).`,
    });

  add(
    gh
      ? { id: 'gh', label: 'GitHub CLI (gh)', status: 'ok', value: `${parseVersion(gh.output)?.join('.') ?? 'found'} · ${gh.path}` }
      : { id: 'gh', label: 'GitHub CLI (gh)', status: 'warn', value: 'Not found', detail: 'Optional. Opening pull requests from Review needs gh.' },
  );
  add(
    node
      ? { id: 'node', label: 'Node.js', status: 'ok', value: `${parseVersion(node.output)?.join('.') ?? 'found'} · ${node.path}` }
      : { id: 'node', label: 'Node.js', status: 'warn', value: 'Not found', detail: 'Built-in extension MCP servers that run on Node need it on PATH.' },
  );

  const kc = d.keychainAvailable();
  add(
    kc === false
      ? { id: 'keychain', label: 'Secure storage (OS keychain)', status: 'warn', value: 'Not available', detail: 'API keys and extension secrets cannot be saved until it is.' }
      : { id: 'keychain', label: 'Secure storage (OS keychain)', status: kc ? 'ok' : 'info', value: kc ? 'Available' : 'Unknown' },
  );

  const dbSize = fileSize(d.dbFile) + fileSize(`${d.dbFile}-wal`);
  add({ id: 'db', label: 'Database', status: 'info', value: `${d.dbFile} · ${formatBytes(dbSize)}` });

  const port = d.mcpPort();
  add(port ? { id: 'mcp', label: 'oIDE MCP server', status: 'ok', value: `127.0.0.1:${port}` } : { id: 'mcp', label: 'oIDE MCP server', status: 'error', value: 'Not listening', detail: 'Permission prompts and oIDE tools are unavailable to agents.' });

  add({ id: 'logs', label: 'Logs', status: d.fileLoggingOk() ? 'ok' : 'warn', value: d.logsDir, ...(d.fileLoggingOk() ? {} : { detail: 'Writing log files failed (disk full?); retrying.' }) });
  add({ id: 'crash', label: 'Crash reports', status: 'info', value: d.crashReportsEnabled() ? 'On (saved on this computer only, never uploaded)' : 'Off' });
  // Home-only redaction here, so the row shows where app data lives (`~/…`), not `<userData>`;
  // outside home it is `<userData>`, never the raw path. `r` still strips registered secrets.
  const appData = appDataLocation(d.userDataDir, d.homeRedactor ?? new Redactor(), d.realpath);
  checks.push({ id: 'userData', label: 'App data', status: 'info', value: r(appData.value), ...(appData.detail ? { detail: appData.detail } : {}) });

  const generatedAt = new Date((d.now ?? Date.now)()).toISOString();
  return { generatedAt, checks, report: formatReport(generatedAt, checks) };
}

const MARK: Record<DiagnosticCheck['status'], string> = { ok: 'ok  ', warn: 'warn', error: 'FAIL', info: '    ' };

export function formatReport(generatedAt: string, checks: DiagnosticCheck[]): string {
  const lines = [`oIDE diagnostics · ${generatedAt}`, ''];
  for (const c of checks) {
    lines.push(`[${MARK[c.status]}] ${c.label}: ${c.value}`);
    if (c.detail) lines.push(`       ${c.detail}`);
  }
  return lines.join('\n');
}
