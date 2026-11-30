import { spawn as spawnChild, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, isAbsolute } from 'node:path';
import type { ShellPathOutcome } from '@oide/protocol';

/**
 * The login shell's PATH, for an oIDE opened from the Dock, Finder or a desktop launcher.
 *
 * macOS starts such an app with launchd's PATH (`/usr/bin:/bin:/usr/sbin:/sbin`), not the one the
 * user's shell builds in `~/.zprofile` and `~/.zshrc`; Linux launchers miss what `~/.bashrc` adds
 * (nvm, for one). oIDE then reported `claude` (`~/.local/bin`), `gh` and `pnpm` (`/opt/homebrew/bin`)
 * and `node` (nvm) as not installed while a terminal found them, and agents, extension MCP servers
 * and language servers could not run them either. So main asks the user's login shell for its PATH
 * at startup and, when it has folders the inherited PATH lacks, uses the shell's PATH followed by
 * the inherited entries it does not have (the order a terminal sees, so `/opt/homebrew/bin/python3`
 * still wins over `/usr/bin/python3` when the shell says so).
 *
 * - Only PATH is read (`printenv PATH` between two random markers, so whatever the startup files
 *   print is ignored). No other variable, such as a token, comes from the shell.
 * - Relative and empty entries are dropped (SEC-01: they would resolve against a repository).
 * - The shell runs in the home folder, detached (no controlling terminal to take over when oIDE
 *   was started from one), with stdin closed and `OIDE_RESOLVING_ENVIRONMENT=1` so startup files
 *   can skip slow work. It is killed after `timeoutMs`; any failure leaves PATH as it was.
 */

export interface ShellPathResult {
  outcome: ShellPathOutcome;
  /** The PATH to use; set only when `outcome` is `added`. */
  path?: string;
  /** How many folders the shell's PATH has that the inherited one lacked. */
  added: number;
  /** Basename of the shell that was asked (`zsh`), for Settings › Diagnostics. */
  shell?: string;
  ms: number;
}

export type SpawnFn = (file: string, args: readonly string[], opts: SpawnOptions) => ChildProcess;

export interface ShellPathOptions {
  platform?: NodeJS.Platform;
  /** The environment oIDE inherited (default `process.env`); it is never modified here. */
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  spawn?: SpawnFn;
  /** The account's shell when `$SHELL` is unusable (default `os.userInfo().shell`). */
  accountShell?: () => string | null | undefined;
  now?: () => number;
}

/** Long enough for nvm, conda or oh-my-zsh on a cold start; startup waits at most this long. */
export const SHELL_PATH_TIMEOUT_MS = 5_000;
const MAX_OUTPUT = 1024 * 1024;

/** Env vars that must never leak from Electron into a user shell (also used for terminals). */
export const SHELL_STRIP_ENV = /^(ELECTRON_|NODE_OPTIONS$|VITE_|OIDE_USER_DATA$|CHROME_)/;

/**
 * Whether to ask the login shell at all: never on Windows (GUI apps get the full PATH there), and
 * only in packaged builds (`pnpm dev` and e2e start from a terminal or a test harness, so their
 * PATH is already right). `OIDE_SHELL_PATH=1` / `0` forces it on or off.
 */
export function shellPathWanted(platform: NodeJS.Platform, packaged: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  if (platform === 'win32') return false;
  if (env.OIDE_SHELL_PATH === '1') return true;
  if (env.OIDE_SHELL_PATH === '0') return false;
  return packaged;
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function defaultAccountShell(): string | null | undefined {
  try {
    return userInfo().shell;
  } catch {
    return undefined;
  }
}

/** `$SHELL` when it is an absolute path to a file, else the account's shell, else the platform default. */
export function loginShell(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, accountShell: () => string | null | undefined = defaultAccountShell): string {
  for (const s of [env.SHELL, accountShell()]) if (s && isAbsolute(s) && isFile(s)) return s;
  return platform === 'darwin' ? '/bin/zsh' : '/bin/sh';
}

/**
 * Login and interactive, so the same startup files run as in a terminal window (`~/.zprofile` and
 * `~/.zshrc`; `~/.bash_profile`, which usually sources `~/.bashrc`). csh and tcsh take `-ic`:
 * their `-l` is only accepted as the sole flag.
 */
export function shellArgs(shell: string, command: string): string[] {
  return /^t?csh$/.test(basename(shell)) ? ['-ic', command] : ['-l', '-i', '-c', command];
}

/** The text between the markers, when it is one line (a PATH never holds a newline or NUL). */
export function parseMarked(output: string, start: string, end: string): string | undefined {
  const i = output.indexOf(start);
  if (i < 0) return undefined;
  const j = output.indexOf(end, i + start.length);
  if (j < 0) return undefined;
  const value = output.slice(i + start.length, j).trim();
  return value && !/[\r\n\0]/.test(value) ? value : undefined;
}

const absoluteEntries = (path: string): string[] => path.split(':').filter((d) => d.length > 0 && isAbsolute(d));

/** Absolute entries of `primary`, then those of `secondary` it lacks; empty, relative and repeated entries are dropped. */
export function mergePath(primary: string, secondary: string): string {
  return [...new Set([...absoluteEntries(primary), ...absoluteEntries(secondary)])].join(':');
}

/** What to do with the shell's PATH: `added` (with the merged PATH) only when it has new folders. */
export function comparePath(shellPath: string, inherited: string): Pick<ShellPathResult, 'outcome' | 'path' | 'added'> {
  const have = new Set(inherited.split(':'));
  const added = new Set(absoluteEntries(shellPath).filter((d) => !have.has(d))).size;
  return added ? { outcome: 'added', added, path: mergePath(shellPath, inherited) } : { outcome: 'unchanged', added: 0 };
}

/**
 * Ask the user's login shell for its PATH. Resolves (never rejects) within `timeoutMs`, with
 * `path` set when it has folders the inherited PATH lacks; the caller applies it.
 */
export function resolveShellPath(o: ShellPathOptions = {}): Promise<ShellPathResult> {
  const platform = o.platform ?? process.platform;
  const env = o.env ?? process.env;
  const now = o.now ?? Date.now;
  const t0 = now();
  if (platform === 'win32') return Promise.resolve({ outcome: 'skipped', added: 0, ms: 0 });

  const shell = loginShell(env, platform, o.accountShell);
  const id = randomBytes(8).toString('hex');
  const start = `__OIDE_PATH_START_${id}__`;
  const end = `__OIDE_PATH_END_${id}__`;
  const childEnv: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !SHELL_STRIP_ENV.test(k)) childEnv[k] = v;
  childEnv.OIDE_RESOLVING_ENVIRONMENT = '1';
  // oh-my-zsh: no "update now?" check on this run.
  childEnv.DISABLE_AUTO_UPDATE = 'true';
  const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir();

  return new Promise((resolve) => {
    const result = (r: Pick<ShellPathResult, 'outcome' | 'path' | 'added'>): ShellPathResult => ({ ...r, shell: basename(shell), ms: Math.max(0, now() - t0) });
    let child: ChildProcess;
    try {
      child = (o.spawn ?? spawnChild)(shell, shellArgs(shell, `echo ${start}; printenv PATH; echo ${end}`), {
        cwd: home,
        env: childEnv,
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      resolve(result({ outcome: 'failed', added: 0 }));
      return;
    }

    let out = '';
    let done = false;
    const finish = (r: Pick<ShellPathResult, 'outcome' | 'path' | 'added'>): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      // A job the startup files left running may hold stdout open: stop reading, do not wait.
      child.stdout?.destroy();
      child.unref();
      resolve(result(r));
    };
    const fromOutput = (): Pick<ShellPathResult, 'outcome' | 'path' | 'added'> => {
      const shellPath = parseMarked(out, start, end);
      return shellPath ? comparePath(shellPath, env.PATH ?? '') : { outcome: 'failed', added: 0 };
    };
    const timer = setTimeout(() => {
      // Detached, so the shell leads its own process group: end it and whatever it started.
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
      finish({ outcome: 'timeout', added: 0 });
    }, o.timeoutMs ?? SHELL_PATH_TIMEOUT_MS);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (out.length < MAX_OUTPUT) out += chunk;
      if (out.includes(end)) finish(fromOutput());
    });
    child.stdout?.on('error', () => undefined);
    child.on('error', () => finish({ outcome: 'failed', added: 0 }));
    child.on('close', () => finish(fromOutput()));
  });
}
