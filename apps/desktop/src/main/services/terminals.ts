import { spawn as spawnChild } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Emit } from '../ipc/emit.js';
import { IpcError } from '../ipc/router.js';
import { SHELL_STRIP_ENV } from '../shell-path.js';

/**
 * Pseudo-terminals for the Raw terminal tab, the Focus inspector Terminal tab and the sign-in
 * terminal (`claude` run through Anthropic's own flow). Backed by @lydell/node-pty (ADR 0003),
 * loaded lazily so a missing native prebuild never blocks app start.
 *
 * Output is coalesced per terminal for ~8 ms and sent as `terminal.data`; exit as `terminal.exit`.
 */

export interface Disposable {
  dispose(): void;
}

export interface PtyLike {
  readonly pid: number;
  onData(listener: (data: string) => void): Disposable;
  onExit(listener: (e: { exitCode: number; signal?: number }) => void): Disposable;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export interface PtySpawnOptions {
  name: string;
  cols: number;
  rows: number;
  cwd: string;
  env: Record<string, string>;
}

export type PtySpawn = (file: string, args: string[], options: PtySpawnOptions) => PtyLike;

export interface CreateTerminalOptions {
  cwd: string;
  /** Run this command line in the user's shell instead of an interactive shell. */
  command?: string;
  cols?: number;
  rows?: number;
  /** Extra env vars (merged over the base env). */
  env?: Record<string, string>;
  /**
   * Typed into the interactive shell once it has started (its first output), as if the user typed
   * it: Files › Run uses it so the shell stays open after the script, with the command in history.
   */
  input?: string;
}

export interface TerminalServiceOptions {
  emit: Emit;
  /** Injected in tests; defaults to @lydell/node-pty's spawn. */
  spawn?: PtySpawn;
  platform?: NodeJS.Platform;
  baseEnv?: () => Record<string, string>;
  flushMs?: number;
}

export function defaultShell(platform: NodeJS.Platform, command?: string): { file: string; args: string[] } {
  if (platform === 'win32') {
    // Absolute (SEC-01): a bare name could resolve against the terminal's cwd, a repo folder.
    const root = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';
    const file = `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    return command ? { file, args: ['-NoLogo', '-NoProfile', '-Command', command] } : { file, args: ['-NoLogo'] };
  }
  const file = process.env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/bash');
  return command ? { file, args: ['-l', '-c', command] } : { file, args: ['-l'] };
}

function defaultEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !SHELL_STRIP_ENV.test(k)) env[k] = v;
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  return env;
}

/** Kill a process and its descendants with `taskkill /T /F` (absolute path: SEC-01). Best effort. */
function taskkillTree(pid: number): void {
  try {
    const taskkill = join(process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    const tk = spawnChild(taskkill, ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    tk.on('error', () => undefined);
  } catch {
    /* the pty close below still ends the console */
  }
}

/**
 * node-pty's Windows `kill()` lists the processes attached to the pty's console by
 * `child_process.fork()`-ing a helper script, then kills each pid. The packaged app turns Electron's
 * `runAsNode` fuse off, and with it `child_process.fork()` throws inside a Promise node-pty never
 * catches: every terminal kill (closing a tab, quitting) was an unhandled rejection, and the listed
 * processes were never killed. Replace that lookup on this pty with a process-tree kill of the shell
 * and an empty list; node-pty then closes the pseudo console as before, which ends anything still
 * attached to it. Does nothing for a pty without that private hook (other platforms, test fakes).
 */
export function guardWindowsPtyKill(pty: PtyLike, killTree: (pid: number) => void = taskkillTree): void {
  const agent = (pty as { _agent?: { _getConsoleProcessList?: unknown } })._agent;
  if (!agent || typeof agent._getConsoleProcessList !== 'function') return;
  agent._getConsoleProcessList = (): Promise<number[]> => {
    if (pty.pid > 0) killTree(pty.pid);
    return Promise.resolve([]);
  };
}

let ptyModule: Promise<PtySpawn> | null = null;
async function loadNodePty(): Promise<PtySpawn> {
  ptyModule ??= import('@lydell/node-pty').then((mod) => {
    const m = (mod as unknown as { default?: typeof mod }).default ?? mod;
    return m.spawn as unknown as PtySpawn;
  });
  return ptyModule;
}

interface Entry {
  pty: PtyLike;
  buffer: string;
  timer: ReturnType<typeof setTimeout> | null;
  disposables: Disposable[];
}

export class TerminalService {
  private readonly terminals = new Map<string, Entry>();
  private readonly platform: NodeJS.Platform;
  private readonly flushMs: number;

  constructor(private readonly opts: TerminalServiceOptions) {
    this.platform = opts.platform ?? process.platform;
    this.flushMs = opts.flushMs ?? 8;
  }

  async create({ cwd, command, cols = 100, rows = 30, env, input }: CreateTerminalOptions): Promise<{ terminalId: string }> {
    const spawn = this.opts.spawn ?? (await loadNodePty());
    const { file, args } = defaultShell(this.platform, command);
    const terminalId = randomUUID();
    let pty: PtyLike;
    try {
      pty = spawn(file, args, {
        name: 'xterm-256color',
        cols: Math.max(2, cols),
        rows: Math.max(1, rows),
        cwd,
        env: { ...(this.opts.baseEnv ?? defaultEnv)(), ...env },
      });
    } catch (err) {
      throw new IpcError(`Could not start a terminal: ${err instanceof Error ? err.message : String(err)}`, 'unavailable');
    }
    if (this.platform === 'win32') guardWindowsPtyKill(pty);
    const entry: Entry = { pty, buffer: '', timer: null, disposables: [] };
    let pendingInput = input;
    entry.disposables.push(
      pty.onData((data) => {
        if (pendingInput !== undefined) {
          const text = pendingInput;
          pendingInput = undefined;
          pty.write(text);
        }
        entry.buffer += data;
        entry.timer ??= setTimeout(() => this.flush(terminalId), this.flushMs);
      }),
      pty.onExit(({ exitCode }) => {
        this.flush(terminalId);
        this.cleanup(terminalId);
        this.opts.emit('terminal.exit', { terminalId, code: exitCode ?? null });
      }),
    );
    this.terminals.set(terminalId, entry);
    return { terminalId };
  }

  write(terminalId: string, data: string): void {
    this.get(terminalId).pty.write(data);
  }

  resize(terminalId: string, cols: number, rows: number): void {
    this.get(terminalId).pty.resize(Math.max(2, cols), Math.max(1, rows));
  }

  kill(terminalId: string): void {
    const entry = this.terminals.get(terminalId);
    if (!entry) return;
    this.flush(terminalId);
    try {
      entry.pty.kill();
    } finally {
      this.cleanup(terminalId);
    }
  }

  has(terminalId: string): boolean {
    return this.terminals.has(terminalId);
  }

  list(): string[] {
    return [...this.terminals.keys()];
  }

  disposeAll(): void {
    for (const id of this.list()) {
      try {
        this.kill(id);
      } catch {
        /* already gone */
      }
    }
  }

  private get(terminalId: string): Entry {
    const entry = this.terminals.get(terminalId);
    if (!entry) throw new IpcError(`No terminal ${terminalId}`, 'not_found');
    return entry;
  }

  private flush(terminalId: string): void {
    const entry = this.terminals.get(terminalId);
    if (!entry) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (!entry.buffer) return;
    const data = entry.buffer;
    entry.buffer = '';
    this.opts.emit('terminal.data', { terminalId, data });
  }

  private cleanup(terminalId: string): void {
    const entry = this.terminals.get(terminalId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    for (const d of entry.disposables) d.dispose();
    this.terminals.delete(terminalId);
  }
}
