import { helperEnv } from './voice/node-helper.js';

/** Structural type of Electron's `utilityProcess` module. */
export interface UtilityProcessLike {
  fork(
    modulePath: string,
    args?: string[],
    options?: { serviceName?: string; stdio?: 'pipe' | 'ignore' | 'inherit'; env?: Record<string, string>; execArgv?: string[] },
  ): {
    /** Undefined until `spawn` and after `exit`. */
    readonly pid: number | undefined;
    postMessage(message: unknown): void;
    on(event: 'message', cb: (message: unknown) => void): void;
    on(event: 'exit', cb: (code: number) => void): void;
    on(event: 'spawn', cb: () => void): void;
  };
}

export interface UtilityHelper<Req> {
  postMessage(msg: Req): void;
  onMessage(cb: (msg: unknown) => void): void;
  onExit(cb: (code: number | null) => void): void;
  /** Its pid, once it has one: Electron knows it only after the start. */
  onPid(cb: (pid: number) => void): void;
  /** With SIGKILL: a frozen process never handles SIGTERM. */
  kill(): void;
}

/**
 * A helper process in Electron with a small environment, which `kill` ends for certain: the file watcher (main/watcher/) and the
 * PDF reader (main/pdf/). Under plain Node both use `forkNodeHelper`.
 */
export function utilityProcessHelper<Req>(up: UtilityProcessLike, entry: string, opts: { serviceName: string; execArgv?: string[] }): UtilityHelper<Req> {
  const child = up.fork(entry, [], { ...opts, stdio: 'ignore', env: helperEnv() });
  let killed = false;
  // By pid: Electron's own `kill()` takes no signal and sends SIGTERM.
  const kill = () => {
    killed = true;
    if (child.pid === undefined) return;
    try {
      process.kill(child.pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  };
  child.on('spawn', () => void (killed && kill()));
  return {
    postMessage: (m) => child.postMessage(m),
    onMessage: (cb) => child.on('message', cb),
    onExit: (cb) => child.on('exit', (code) => cb(code)),
    onPid: (cb) => child.on('spawn', () => void (child.pid !== undefined && cb(child.pid))),
    kill,
  };
}
