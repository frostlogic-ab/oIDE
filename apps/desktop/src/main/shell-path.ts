import { spawn as spawnChild, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import type { ShellPathOutcome } from '@oide/protocol';

/**
 * The login shell's PATH, for an oIDE opened from the Dock, Finder or a desktop launcher (ADR 0028).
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
 *   can skip slow work. It is killed after `timeoutMs`; any failure leaves PATH as it was. Jobs
 *   the startup files start in the background are left to finish, as in a terminal window that
 *   stays open: ending them could cut off work such as a `zcompile` run.
 * - The answer is saved in userData (`shell-path.json`), so the next start applies it at once and
 *   does not wait for slow startup files; the fresh answer replaces it when it comes
 *   (`StartupShellPath`).
 */

export interface ShellPathResult {
  outcome: ShellPathOutcome;
  /** The shell's own PATH, as it printed it (when it answered). */
  shellPath?: string;
  /** The PATH to use; set only when `outcome` is `added`. */
  path?: string;
  /** How many folders the shell's PATH has that the inherited one lacked. */
  added: number;
  /** Basename of the shell that was asked (`zsh`), for Settings › Diagnostics. */
  shell?: string;
  ms: number;
  /** PATH is the one saved at the last start (the fresh answer is pending, or did not come). */
  saved?: boolean;
}

export type SpawnFn = (file: string, args: readonly string[], opts: SpawnOptions) => ChildProcess;

export interface ShellPathOptions {
  platform?: NodeJS.Platform;
  /** The environment oIDE inherited (default `process.env`); `resolveShellPath` never modifies it. */
  env?: NodeJS.ProcessEnv;
  /** The shell to ask (default `loginShell(env)`). */
  shell?: string;
  timeoutMs?: number;
  spawn?: SpawnFn;
  /** The account's shell when `$SHELL` is unusable (default `os.userInfo().shell`). */
  accountShell?: () => string | null | undefined;
  now?: () => number;
}

/** Long enough for nvm, conda or oh-my-zsh on a cold start; the first start waits at most this long. */
export const SHELL_PATH_TIMEOUT_MS = 5_000;
/** After the shell exits, how long its last output may take (a job it left may hold stdout open). */
const EXIT_GRACE_MS = 250;
const MAX_OUTPUT = 1024 * 1024;
const SKIPPED: ShellPathResult = { outcome: 'skipped', added: 0, ms: 0 };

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

const POSIX_SHELLS = /^(?:sh|bash|zsh|dash|ash|ksh|ksh93|mksh|oksh|pdksh|yash)$/;
const CSH = /^t?csh$/;

/**
 * How to run `command` in a login, interactive shell, so the same startup files run as in a
 * terminal window (`~/.zprofile` and `~/.zshrc`; `~/.bash_profile`, which usually sources
 * `~/.bashrc`). csh and tcsh accept `-l` only as their sole flag, so they get `-ic` and a `-` in
 * front of `argv[0]`, the other way to start a login shell (`/etc/csh.login`, `~/.login`).
 */
export function shellInvocation(shell: string, command: string): { args: string[]; argv0?: string } {
  const name = basename(shell);
  return CSH.test(name) ? { args: ['-ic', command], argv0: `-${name}` } : { args: ['-l', '-i', '-c', command] };
}

/**
 * `printenv PATH` between two markers, written so that an alias or function named `printf` or
 * `printenv` in the startup files cannot change the answer: in POSIX shells `command` skips
 * functions and `\` skips aliases (ksh93 even aliases `command` itself); csh has no functions and
 * `\` skips its aliases; fish's `command` skips functions (its aliases are functions).
 */
export function probeCommand(shell: string, start: string, end: string): string {
  const name = basename(shell);
  if (POSIX_SHELLS.test(name)) return `command \\printf ${start}; command \\printenv PATH; command \\printf ${end}`;
  if (CSH.test(name)) return `\\printf ${start}; \\printenv PATH; \\printf ${end}`;
  if (name === 'fish') return `command printf ${start}; command printenv PATH; command printf ${end}`;
  return `printf ${start}; printenv PATH; printf ${end}`;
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
  if (platform === 'win32') return Promise.resolve(SKIPPED);

  // Compared with what oIDE inherited, even if the caller changes PATH while the shell runs.
  const inherited = env.PATH ?? '';
  const shell = o.shell ?? loginShell(env, platform, o.accountShell);
  const id = randomBytes(8).toString('hex');
  const start = `__OIDE_PATH_START_${id}__`;
  const end = `__OIDE_PATH_END_${id}__`;
  const childEnv: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !SHELL_STRIP_ENV.test(k)) childEnv[k] = v;
  childEnv.OIDE_RESOLVING_ENVIRONMENT = '1';
  // oh-my-zsh: no "update now?" check on this run.
  childEnv.DISABLE_AUTO_UPDATE = 'true';
  const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir();
  const { args, argv0 } = shellInvocation(shell, probeCommand(shell, start, end));

  return new Promise((resolve) => {
    type Answer = Pick<ShellPathResult, 'outcome' | 'path' | 'added' | 'shellPath'>;
    const result = (r: Answer): ShellPathResult => ({ ...r, shell: basename(shell), ms: Math.max(0, now() - t0) });
    let child: ChildProcess;
    try {
      child = (o.spawn ?? spawnChild)(shell, args, {
        cwd: home,
        env: childEnv,
        detached: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        ...(argv0 ? { argv0 } : {}),
      });
    } catch {
      resolve(result({ outcome: 'failed', added: 0 }));
      return;
    }

    let out = '';
    let done = false;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const finish = (r: Answer): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      // A job the startup files left running may hold stdout open: stop reading, do not wait.
      child.stdout?.destroy();
      child.unref();
      resolve(result(r));
    };
    const fromOutput = (): Answer => {
      const shellPath = parseMarked(out, start, end);
      return shellPath ? { ...comparePath(shellPath, inherited), shellPath } : { outcome: 'failed', added: 0 };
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
    // 'close' waits for every holder of stdout; after 'exit', only give the last output a moment.
    child.on('exit', () => {
      grace ??= setTimeout(() => finish(fromOutput()), EXIT_GRACE_MS);
    });
    child.on('close', () => finish(fromOutput()));
  });
}

const SAVED_FILE = 'shell-path.json';

/** The PATH `shell` printed at the last start (userData `shell-path.json`), when it was the same shell. */
export function readSavedShellPath(dir: string, shell: string): string | undefined {
  try {
    const v = JSON.parse(readFileSync(join(dir, SAVED_FILE), 'utf8')) as { shell?: unknown; path?: unknown };
    if (v.shell !== shell || typeof v.path !== 'string') return undefined;
    return v.path.length > 0 && v.path.length < 65_536 && !/[\r\n\0]/.test(v.path) ? v.path : undefined;
  } catch {
    return undefined;
  }
}

export function saveShellPath(dir: string, shell: string, path: string): void {
  try {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, SAVED_FILE);
    writeFileSync(`${file}.tmp`, JSON.stringify({ shell, path }), 'utf8');
    renameSync(`${file}.tmp`, file);
  } catch {
    // Costs only a wait for the shell at the next start.
  }
}

export interface StartupShellPathOptions extends ShellPathOptions {
  /** Whether to ask the shell at all (`shellPathWanted`). */
  wanted: boolean;
  /** Where the last answer is saved (userData). */
  dir: string;
  /** With a saved PATH, how long after the shell started `apply()` waits for a fresh answer first. */
  savedWaitMs?: number;
  /** Default `resolveShellPath`. */
  resolve?: (o: ShellPathOptions) => Promise<ShellPathResult>;
}

/** Most shells answer within this; a slower one does not hold startup up when a saved PATH exists. */
export const SAVED_WAIT_MS = 1_500;

/**
 * The startup flow (index.ts). The constructor asks the shell at once. `apply()`, called before any
 * service starts, uses the shell's answer when it comes in time. Without a saved PATH it waits for it
 * (at most the shell timeout, so only on the first start). With one, it waits at most
 * `savedWaitMs` from the shell's start, then uses the saved PATH, also when the shell did not
 * answer this time. A later fresh answer replaces the saved PATH for the rest of the session
 * (`fresh` resolves once it has) and is saved for the next start. Programs resolved during startup
 * (restored agents, `gh`, the Node for the secrets launcher) keep what the saved PATH gave them
 * until the next start.
 */
export class StartupShellPath {
  /** The fresh answer, once it has been saved (and applied, when startup used the saved PATH). */
  readonly fresh: Promise<ShellPathResult>;
  private result: ShellPathResult = SKIPPED;
  private state: 'pending' | 'saved' | 'final' = 'pending';
  private answer: ShellPathResult | undefined;
  private savedRead: { path: string | undefined } | undefined;
  private readonly env: NodeJS.ProcessEnv;
  private readonly inherited: string;
  private readonly shell: string | undefined;
  private readonly now: () => number;
  private readonly t0: number;

  constructor(private readonly o: StartupShellPathOptions) {
    this.env = o.env ?? process.env;
    this.inherited = this.env.PATH ?? '';
    this.now = o.now ?? Date.now;
    this.t0 = this.now();
    const platform = o.platform ?? process.platform;
    if (!o.wanted || platform === 'win32') {
      this.shell = undefined;
      this.fresh = Promise.resolve(SKIPPED);
      return;
    }
    const shell = o.shell ?? loginShell(this.env, platform, o.accountShell);
    this.shell = shell;
    this.fresh = (o.resolve ?? resolveShellPath)({ ...o, env: this.env, shell }).then((r) => this.landed(r));
  }

  /** What Settings › Diagnostics shows. */
  current(): ShellPathResult {
    return this.result;
  }

  /** Call before any service resolves a program or starts an agent. Never rejects. */
  async apply(): Promise<ShellPathResult> {
    if (!this.shell || this.state !== 'pending') return this.result;
    const saved = this.saved();
    if (!saved) return this.use(this.answer ?? (await this.fresh));
    if (!this.answer) {
      const wait = Math.max(0, (this.o.savedWaitMs ?? SAVED_WAIT_MS) - (this.now() - this.t0));
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (wait > 0) await Promise.race([this.fresh, new Promise<void>((r) => (timer = setTimeout(r, wait)))]);
      clearTimeout(timer);
    }
    if (this.answer?.shellPath) return this.use(this.answer);
    const c = comparePath(saved, this.inherited);
    this.setPath(c.path ?? this.inherited);
    this.result = { ...c, shellPath: saved, shell: basename(this.shell), ms: 0, saved: true };
    if (!this.answer) {
      this.state = 'saved';
      return this.result;
    }
    // The shell already failed this time: keep the saved PATH, and say so in Diagnostics.
    this.state = 'final';
    this.result = { ...this.result, outcome: this.answer.outcome, ms: this.answer.ms };
    return this.result;
  }

  private use(r: ShellPathResult): ShellPathResult {
    this.state = 'final';
    this.setPath(r.path ?? this.inherited);
    this.result = r;
    return r;
  }

  private saved(): string | undefined {
    if (!this.shell) return undefined;
    this.savedRead ??= { path: readSavedShellPath(this.o.dir, this.shell) };
    return this.savedRead.path;
  }

  private setPath(p: string): void {
    if (this.env.PATH !== p) this.env.PATH = p;
  }

  private landed(r: ShellPathResult): ShellPathResult {
    this.answer = r;
    if (this.shell && r.shellPath && r.shellPath !== this.saved()) saveShellPath(this.o.dir, this.shell, r.shellPath);
    if (this.state !== 'saved') return r;
    this.state = 'final';
    if (!r.shellPath) {
      // No answer this time: keep the saved PATH, and say so in Diagnostics.
      this.result = { ...this.result, outcome: r.outcome, ms: r.ms };
      return r;
    }
    // The fresh answer wins: the startup files may have changed since the last start.
    this.use(r);
    return r;
  }
}
