import { fork as cpFork } from 'node:child_process';
import { dirname } from 'node:path';

/**
 * The speech and voice helpers under plain Node (the web server, wiki web-mode.md): `child_process.fork` in place of
 * Electron's `utilityProcess`. The `advanced` serialization carries a `Float32Array` as one. The helper ends with this
 * process: the workers exit when the channel to their parent closes, however the parent ended. The file watcher process
 * (main/watcher/) starts the same way, with SIGKILL as its `killSignal`.
 */

export interface NodeHelper<Req> {
  postMessage(msg: Req): void;
  onMessage(cb: (msg: unknown) => void): void;
  onExit(cb: (code: number | null, reason?: string) => void): void;
  kill(): void;
  /** Undefined when it did not start. */
  readonly pid: number | undefined;
}

/** All a helper gets of this process's environment: where its native libraries are. Never keys, tokens or a proxy. */
const HELPER_ENV = ['SystemRoot', 'LD_LIBRARY_PATH'];
export const helperEnv = (): Record<string, string> => Object.fromEntries(HELPER_ENV.flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]])));

export function forkNodeHelper<Req extends object>(entry: string, opts: { execArgv?: string[]; killSignal?: NodeJS.Signals } = {}): NodeHelper<Req> {
  // Its output is dropped, as on the desktop: the engine names words it cannot say there.
  const child = cpFork(entry, [], { cwd: dirname(entry), env: helperEnv(), execArgv: opts.execArgv ?? [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' });
  const kill = () => void child.kill(opts.killSignal);
  return {
    postMessage: (m) => {
      // A helper that is already gone: its exit fails the request.
      if (child.connected) child.send(m, (err) => void (err && kill()));
    },
    onMessage: (cb) => child.on('message', cb),
    onExit: (cb) => {
      child.on('exit', (code, signal) => cb(code, signal ? `signal ${signal}` : undefined));
      // It never started (no `exit` follows). Without a listener this error would be thrown in the server.
      child.on('error', (err) => {
        kill();
        cb(null, err.message);
      });
    },
    kill,
    pid: child.pid,
  };
}
