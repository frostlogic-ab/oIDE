import { resolve } from 'node:path';
import type { Logger } from '../ipc/router.js';
import type { WatchFn } from '../services/git.js';
import { forkNodeHelper, helperEnv } from '../voice/node-helper.js';
import { type WatchRequest, watchReplySchema } from './watch-messages.js';

/**
 * Main's side of the file watcher process (watch-worker.ts, ADR 0071): one child for all folders, started on the first
 * subscribe. `@parcel/watcher` can block its thread forever; there it blocks the child, which is then killed. Every
 * running subscription gets one `onError`, and the next subscribe starts another child. Nothing here subscribes again
 * by itself: the caller does, with its own growing wait (`GitService.watchLost`).
 */

/** The child ended, froze or lost its watcher backend (or oIDE is quitting): the folder is not watched. */
export class WatcherLostError extends Error {
  override name = 'WatcherLostError';
}

/** Why a child was replaced. Fixed values: they go into error reports (telemetry), which never carry a path. */
export type WatcherLostReason = 'exited' | 'not-answering' | 'backend-error';

/** A running child: Electron's `utilityProcess.fork` or a plain Node child process (structural, no Electron import). */
export interface WatcherHelper {
  postMessage(msg: WatchRequest): void;
  onMessage(cb: (msg: unknown) => void): void;
  /** `reason` when there is no exit code: a signal, or why it did not start. */
  onExit(cb: (code: number | null, reason?: string) => void): void;
  /** Its pid, once it has one: Electron knows it only after the start. */
  onPid(cb: (pid: number) => void): void;
  /** With SIGKILL: a frozen or stopped process never handles SIGTERM. */
  kill(): void;
}
export type ForkWatcherHelper = () => WatcherHelper;

/** Structural type of Electron's `utilityProcess` module. */
export interface WatcherUtilityProcessLike {
  fork(
    modulePath: string,
    args?: string[],
    options?: { serviceName?: string; stdio?: 'pipe' | 'ignore' | 'inherit'; env?: Record<string, string> },
  ): {
    /** Undefined until `spawn` and after `exit`. */
    readonly pid: number | undefined;
    postMessage(message: unknown): void;
    on(event: 'message', cb: (message: unknown) => void): void;
    on(event: 'exit', cb: (code: number) => void): void;
    on(event: 'spawn', cb: () => void): void;
  };
}

/** Electron: the child is a `utilityProcess` running the bundled watch-worker.js. */
export function utilityProcessWatcherHelper(up: WatcherUtilityProcessLike, entry: string): ForkWatcherHelper {
  return () => {
    const child = up.fork(entry, [], { serviceName: 'oIDE file watcher', stdio: 'ignore', env: helperEnv() });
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
  };
}

/** Plain Node (the web server): the child is a child process running the bundled watch-worker.js. */
export function nodeWatcherHelper(entry: string, opts?: { execArgv?: string[] }): ForkWatcherHelper {
  return () => {
    const helper = forkNodeHelper<WatchRequest>(entry, { ...opts, killSignal: 'SIGKILL' });
    return { ...helper, onPid: (cb) => void (helper.pid !== undefined && cb(helper.pid)) };
  };
}

/** Errors that end the library's one native thread, reported for a folder but true for all of them (InotifyBackend.cc). */
const BACKEND_ERROR = /Unable to poll|Unable to read|Error reading from inotify/;

/** How long `dispose` waits to see a killed child end. */
const EXIT_WAIT_MS = 2000;

interface Sub {
  /** `ended`: it reported its error or was unsubscribed; its callbacks are not called any more. */
  state: 'starting' | 'running' | 'ended';
  onChange: Parameters<WatchFn>[1];
  onError: Parameters<WatchFn>[2];
  ready: () => void;
  fail: (err: Error) => void;
  /** Set while an unsubscribe waits for the child. */
  closed?: () => void;
}

interface Child {
  helper: WatcherHelper;
  subs: Map<number, Sub>;
  pid?: number;
  /** It watched a folder, so its native library loaded. */
  watched: boolean;
  /** Pings sent since the last message from the child. */
  unanswered: number;
  timer: ReturnType<typeof setInterval>;
  exited: Promise<void>;
}

export interface WatcherProcessOptions {
  fork: ForkWatcherHelper;
  /** Time between pings (default 5 s). */
  pingMs?: number;
  /** A child that says nothing for this long is frozen (default 20 s). */
  timeoutMs?: number;
  log?: Pick<Logger, 'info' | 'warn'>;
  /** A child was lost and killed (not on `dispose`): for the error report. */
  onLost?: (reason: WatcherLostReason) => void;
}

export class WatcherProcess {
  private readonly o: WatcherProcessOptions;
  private child: Child | undefined;
  private nextId = 1;
  private disposed = false;

  constructor(o: WatcherProcessOptions) {
    this.o = o;
  }

  private get timeoutMs(): number {
    return this.o.timeoutMs ?? 20_000;
  }

  readonly watch: WatchFn = async (dir, onChange, onError) => {
    if (this.disposed) throw new WatcherLostError('oIDE is quitting.');
    const child = (this.child ??= this.start());
    const id = this.nextId++;
    await new Promise<void>((ready, fail) => {
      child.subs.set(id, { state: 'starting', onChange, onError, ready, fail });
      // Absolute here: the child has another working directory.
      child.helper.postMessage({ type: 'subscribe', id, dir: resolve(dir) });
    });
    let closing: Promise<void> | undefined;
    return { unsubscribe: () => (closing ??= this.unsubscribe(child, id)) };
  };

  /** Kills the child. Subscribes still starting reject; running subscriptions end without an `onError`. */
  async dispose(): Promise<void> {
    this.disposed = true;
    const child = this.child;
    if (!child) return;
    this.drop(child, new WatcherLostError('oIDE is quitting.'));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([child.exited, new Promise<void>((r) => (timer = setTimeout(r, EXIT_WAIT_MS)))]);
    clearTimeout(timer);
  }

  private start(): Child {
    const helper = this.o.fork();
    let exited = () => {};
    const child: Child = {
      helper,
      subs: new Map(),
      watched: false,
      unanswered: 0,
      timer: setInterval(() => this.ping(child), this.o.pingMs ?? 5000),
      exited: new Promise((r) => (exited = r)),
    };
    child.timer.unref?.();
    helper.onMessage((raw) => {
      if (this.child === child) this.received(child, raw);
    });
    helper.onExit((code, reason) => {
      exited();
      this.lost(child, 'exited', `it exited (${reason ?? `code ${code ?? 'none'}`})`);
    });
    helper.onPid((pid) => {
      child.pid = pid;
      this.o.log?.info?.('file watcher process started', { pid });
    });
    helper.postMessage({ type: 'start', mainPid: process.pid });
    return child;
  }

  /**
   * Silence is counted in pings, not read from a clock: while main does not run (a sleeping laptop, a busy main
   * thread) no ping is sent, so that time does not count. The verdict waits for `setImmediate`, which comes after the
   * event loop has handed over messages that arrived meanwhile.
   */
  private ping(child: Child): void {
    if (child.unanswered * (this.o.pingMs ?? 5000) >= this.timeoutMs) {
      setImmediate(() => {
        if (child.unanswered) this.lost(child, 'not-answering', `it did not answer for ${this.timeoutMs} ms`);
      });
      return;
    }
    child.unanswered++;
    child.helper.postMessage({ type: 'ping' });
  }

  private received(child: Child, raw: unknown): void {
    child.unanswered = 0;
    const parsed = watchReplySchema.safeParse(raw);
    if (!parsed.success) return this.o.log?.warn('file watcher process sent an unknown message');
    const m = parsed.data;
    if (m.type === 'pong') return;
    const sub = child.subs.get(m.id);
    if ((m.type === 'failed' || m.type === 'watch-error') && BACKEND_ERROR.test(m.error)) return this.lost(child, 'backend-error', m.error);
    if (!sub) return;
    if (m.type === 'changed') {
      if (sub.state !== 'ended') sub.onChange(m.paths);
    } else if (m.type === 'ready') {
      if (sub.state !== 'starting') return;
      // Once per child. The release checks the packaged app by this line (tools/watcher-check/packaged.mjs).
      if (!child.watched) this.o.log?.info?.('file watcher process is watching', { pid: child.pid });
      child.watched = true;
      sub.state = 'running';
      sub.ready();
    } else if (m.type === 'failed') {
      child.subs.delete(m.id);
      sub.fail(new Error(m.error));
    } else if (m.type === 'unsubscribed') {
      child.subs.delete(m.id);
      sub.closed?.();
    } else if (sub.state === 'running') {
      sub.state = 'ended';
      sub.onError(new Error(m.error));
    } else if (sub.state === 'starting') {
      // No subscription was handed out that the caller could close.
      child.subs.delete(m.id);
      child.helper.postMessage({ type: 'unsubscribe', id: m.id });
      sub.fail(new Error(m.error));
    }
  }

  /**
   * Waits until the child let go of the folder (on Windows it cannot be deleted before), but never longer than the
   * timeout: the native unsubscribe can hang in a thread of a child that still answers pings.
   */
  private unsubscribe(child: Child, id: number): Promise<void> {
    const sub = child.subs.get(id);
    if (!sub || this.child !== child) return Promise.resolve();
    sub.state = 'ended';
    return new Promise((done) => {
      const timer = setTimeout(() => {
        child.subs.delete(id);
        this.o.log?.warn('file watcher process did not confirm an unsubscribe');
        done();
      }, this.timeoutMs);
      sub.closed = () => {
        clearTimeout(timer);
        done();
      };
      child.helper.postMessage({ type: 'unsubscribe', id });
    });
  }

  private lost(child: Child, reason: WatcherLostReason, why: string): void {
    if (this.child !== child) return;
    const err = new WatcherLostError(`The file watcher process was lost: ${why}`);
    this.o.log?.warn('file watcher process lost', { reason, why, folders: child.subs.size, ...(child.pid === undefined ? {} : { pid: child.pid }) });
    this.o.onLost?.(reason);
    for (const sub of this.drop(child, err)) {
      try {
        sub.onError(err);
      } catch (e) {
        // One caller's mistake must not keep the others from hearing of it.
        this.o.log?.warn('file watcher error handler failed', e);
      }
    }
  }

  /** Kills the child and settles whatever waits for it. Returns the subscriptions that were running. */
  private drop(child: Child, err: WatcherLostError): Sub[] {
    // First, so a subscribe or unsubscribe made from a callback does not reach this child.
    this.child = undefined;
    clearInterval(child.timer);
    child.helper.kill();
    const running: Sub[] = [];
    for (const sub of child.subs.values()) {
      if (sub.state === 'starting') sub.fail(err);
      else if (sub.state === 'running') running.push(sub);
      sub.state = 'ended';
      sub.closed?.();
    }
    child.subs.clear();
    return running;
  }
}
