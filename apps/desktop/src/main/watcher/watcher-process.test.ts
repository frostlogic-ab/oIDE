import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished, type TestContext, vi } from 'vitest';
import type { UtilityProcessLike } from '../utility-helper.js';
import { isRunning } from '../voice/node-helper.testing.js';
import type { WatchReply, WatchRequest } from './watch-messages.js';
import {
  nodeWatcherHelper,
  utilityProcessWatcherHelper,
  type WatcherHelper,
  WatcherLostError,
  WatcherProcess,
  type WatcherProcessOptions,
} from './watcher-process.js';
import { sourceWatcherHelper, TS_ARGV, WORKER } from './watcher-process.testing.js';

/** The file watcher process (ADR 0071): the real watch-worker.ts in a real Node process, and a fake child for what cannot be provoked. */

const file = (rel: string) => new URL(rel, import.meta.url);
const FAKE_ARGV = [...TS_ARGV, '--import', file('./fixtures/fake-parcel-watcher.mjs').href];
const WAIT = { timeout: 20_000, interval: 20 };
const PING_MS = 100;
/** The default. A child gets it to start in: on a loaded machine Node alone can take seconds. */
const LONG_MS = 20_000;
/** Set once the child is up, by the tests that wait for a freeze to be noticed. */
const SHORT_MS = 1500;

const folder = (name = 'repo') => {
  const dir = join(mkdtempSync(join(tmpdir(), 'oide-watch-')), name);
  mkdirSync(dir);
  return dir;
};

/** A watcher process on the real worker, and the pid of every child it started. */
function realWatcher(t: TestContext, o: Partial<WatcherProcessOptions> & { argv?: string[] } = {}) {
  const { fork, pids } = sourceWatcherHelper(o.argv);
  const options: WatcherProcessOptions = { fork, pingMs: PING_MS, timeoutMs: LONG_MS, ...o };
  const watcher = new WatcherProcess(options);
  t.onTestFinished(() => watcher.dispose());
  return { watcher, pids, options };
}

/** Subscribes to `dir` and records what it hears (no `vi.fn`: tests side by side share its state). */
async function listen(watcher: WatcherProcess, dir: string) {
  const paths: string[] = [];
  const errors: unknown[] = [];
  const sub = await watcher.watch(
    dir,
    (p) => void paths.push(...(p ?? [])),
    (err) => void errors.push(err),
  );
  return { dir, paths, errors, unsubscribe: () => sub.unsubscribe() };
}

/**
 * Creates a file in the folder and waits until the listener hears of it. On Windows it is written again until then: the library's
 * subscribe ends there before its own thread watches the folder, and what changes in between is never reported.
 */
async function expectReports(l: Awaited<ReturnType<typeof listen>>, name: string) {
  const path = join(l.dir, name);
  const write = () => writeFileSync(path, 'x');
  write();
  const again = process.platform === 'win32' ? setInterval(write, 250) : undefined;
  try {
    await vi.waitFor(() => {
      expect(l.errors).toEqual([]);
      expect(l.paths).toContain(path);
    }, WAIT);
  } finally {
    clearInterval(again);
  }
}

const gone = (pid: number) => vi.waitFor(() => expect(isRunning(pid)).toBe(false), WAIT);

// Side by side: most of the time they wait for a process to start or for the timeout.
describe.concurrent('WatcherProcess on the real worker', { timeout: 60_000 }, () => {
  it('reports a new file by its absolute path, and nothing in .git and node_modules', async (t) => {
    const { watcher, pids } = realWatcher(t);
    const dir = folder();
    const ignored = ['.git', 'node_modules', join('packages', 'a', '.git'), join('packages', 'a', 'node_modules')].map((d) => join(dir, d));
    for (const d of ignored) mkdirSync(d, { recursive: true });
    const l = await listen(watcher, dir);
    await expectReports(l, 'one.txt');
    // After the first report, when the folder is surely watched: only then does their silence prove anything.
    for (const d of ignored) writeFileSync(join(d, 'ignored.txt'), 'x');
    await expectReports(l, 'two.txt');
    expect(l.paths.filter((p) => ignored.some((d) => p.startsWith(d)))).toEqual([]);
    expect(pids).toHaveLength(1);
    expect(pids[0]).not.toBe(process.pid);
  });

  it('one child serves all folders; after an unsubscribe a folder is quiet and the others are not', async (t) => {
    const { watcher, pids } = realWatcher(t);
    const a = await listen(watcher, folder());
    const b = await listen(watcher, folder());
    await expectReports(a, 'a.txt');
    await a.unsubscribe();
    writeFileSync(join(a.dir, 'late.txt'), 'x');
    await expectReports(b, 'b.txt');
    expect(a.paths).not.toContain(join(a.dir, 'late.txt'));
    expect(pids).toHaveLength(1);
  });

  it('a killed child: one onError for each subscription, and the next subscribe starts another child', async (t) => {
    const { watcher, pids } = realWatcher(t);
    const a = await listen(watcher, folder());
    const b = await listen(watcher, folder());
    process.kill(pids[0]!, 'SIGKILL');
    await vi.waitFor(() => expect(b.errors).toHaveLength(1), WAIT);
    // It starts none by itself.
    expect(pids).toHaveLength(1);
    const again = await listen(watcher, a.dir);
    await expectReports(again, 'again.txt');
    expect(pids).toHaveLength(2);
    expect(pids[1]).not.toBe(pids[0]);
    for (const l of [a, b]) {
      expect(l.errors).toEqual([expect.any(WatcherLostError)]);
      // The caller closes the dead one, as GitService does.
      await l.unsubscribe();
    }
  });

  it.skipIf(process.platform === 'win32')('a stopped child is killed after the timeout, while this process keeps running', async (t) => {
    const { watcher, pids, options } = realWatcher(t);
    const l = await listen(watcher, folder());
    options.timeoutMs = SHORT_MS;
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    try {
      process.kill(pids[0]!, 'SIGSTOP');
      await vi.waitFor(() => expect(l.errors).toHaveLength(1), WAIT);
      // The timeout holds 75 of them; a thread that was blocked would have none.
      expect(ticks).toBeGreaterThan(10);
    } finally {
      clearInterval(timer);
    }
    await gone(pids[0]!);
    options.timeoutMs = LONG_MS;
    const again = await listen(watcher, l.dir);
    await expectReports(again, 'again.txt');
    expect(pids).toHaveLength(2);
    expect(l.errors).toHaveLength(1);
  });

  it('a child whose main thread blocks is killed; the subscribe that blocked it rejects', async (t) => {
    const { watcher, pids, options } = realWatcher(t, { argv: FAKE_ARGV });
    const l = await listen(watcher, folder());
    options.timeoutMs = SHORT_MS;
    await expect(watcher.watch(folder('blocked'), () => {}, () => {})).rejects.toBeInstanceOf(WatcherLostError);
    expect(l.errors).toHaveLength(1);
    await gone(pids[0]!);
  });

  it('a subscribe that fails for one folder leaves the others running in the same child', async (t) => {
    const { watcher, pids } = realWatcher(t, { argv: FAKE_ARGV });
    const l = await listen(watcher, folder());
    const failed = watcher.watch(folder('no-space'), () => {}, () => {});
    await expect(failed).rejects.toThrow(/No space left on device/);
    await expect(failed).rejects.not.toBeInstanceOf(WatcherLostError);
    await expectReports(l, 'still.txt');
    expect(l.errors).toEqual([]);
    expect(pids).toHaveLength(1);
  });

  it('a child lost while a subscribe starts rejects it', async (t) => {
    const { watcher, pids } = realWatcher(t, { argv: FAKE_ARGV });
    const errors: unknown[] = [];
    await listen(watcher, folder());
    const starting = watcher.watch(folder('never-ready'), () => {}, (err) => void errors.push(err));
    process.kill(pids[0]!, 'SIGKILL');
    await expect(starting).rejects.toBeInstanceOf(WatcherLostError);
    expect(errors).toEqual([]);
  });

  it('a child that cannot start rejects the subscribe', async () => {
    const watcher = new WatcherProcess({ fork: nodeWatcherHelper('/no/such/folder/watch-worker.js') });
    await expect(watcher.watch(folder(), () => {}, () => {})).rejects.toBeInstanceOf(WatcherLostError);
  });

  it.skipIf(process.platform === 'win32')('unsubscribe settles while the child is stopped', async (t) => {
    const { watcher, pids, options } = realWatcher(t);
    const a = await listen(watcher, folder());
    const b = await listen(watcher, folder());
    options.timeoutMs = SHORT_MS;
    process.kill(pids[0]!, 'SIGSTOP');
    await a.unsubscribe();
    // It was closed, so the loss is not its business any more.
    expect(a.errors).toEqual([]);
    await vi.waitFor(() => expect(b.errors).toHaveLength(1), WAIT);
    await gone(pids[0]!);
  });

  it.skipIf(process.platform === 'win32')('dispose settles while the child is stopped, and leaves no child', async (t) => {
    const { watcher, pids } = realWatcher(t, { argv: FAKE_ARGV });
    const l = await listen(watcher, folder());
    const starting = expect(watcher.watch(folder('never-ready'), () => {}, () => {})).rejects.toBeInstanceOf(WatcherLostError);
    process.kill(pids[0]!, 'SIGSTOP');
    const closing = l.unsubscribe();
    const started = performance.now();
    await watcher.dispose();
    expect(performance.now() - started).toBeLessThan(LONG_MS / 2);
    await gone(pids[0]!);
    await closing;
    await starting;
    expect(l.errors).toEqual([]);
    await expect(watcher.watch(l.dir, () => {}, () => {})).rejects.toBeInstanceOf(WatcherLostError);
    expect(pids).toHaveLength(1);
  });

  it('an unsubscribe that hangs in a child that still answers settles, and the child stays', async (t) => {
    const { watcher, pids, options } = realWatcher(t, { argv: FAKE_ARGV });
    const l = await listen(watcher, folder());
    const stuck = await listen(watcher, folder('never-closed'));
    // Short for this unsubscribe only, not for the child's answers to the pings.
    options.timeoutMs = SHORT_MS;
    const closing = stuck.unsubscribe();
    options.timeoutMs = LONG_MS;
    await closing;
    await expectReports(l, 'still.txt');
    expect(pids).toHaveLength(1);
  });

  it('the child gets none of this process’s environment', async (t) => {
    vi.stubEnv('OIDE_TEST_SECRET', 'x');
    try {
      const { watcher } = realWatcher(t, { argv: FAKE_ARGV });
      const err = await watcher.watch(folder('env'), () => {}, () => {}).catch((e: unknown) => e as Error);
      expect(JSON.parse((err as Error).message)).toBeInstanceOf(Array);
      expect((err as Error).message).not.toContain('OIDE_TEST_SECRET');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(['idle', 'blocked'])('when oIDE is killed, a child that is %s ends', async (state) => {
    const dir = folder(state);
    // Stands in for oIDE: starts the child, says its pid and stays. The default timeout, so it does not kill the child.
    const script = `
      const { nodeWatcherHelper, WatcherProcess } = await import(process.argv[1]);
      const start = nodeWatcherHelper(process.argv[2], { execArgv: process.argv.slice(4) });
      const fork = () => { const h = start(); console.log(h.pid); return h; };
      await new WatcherProcess({ fork }).watch(process.argv[3], () => {}, () => {});
      console.log('ready');`;
    const parent = spawn(process.execPath, [...TS_ARGV, '--input-type=module', '-e', script, '--', file('./watcher-process.ts').href, WORKER, dir, ...FAKE_ARGV], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    let out = '';
    parent.stdout.on('data', (d: Buffer) => (out += d.toString()));
    let pid = 0;
    try {
      await vi.waitFor(() => expect(state === 'blocked' ? existsSync(join(dir, 'is-blocked')) : out.includes('ready')).toBe(true), WAIT);
      pid = parseInt(out, 10);
      expect(isRunning(pid)).toBe(true);
      parent.kill('SIGKILL');
      await gone(pid);
    } finally {
      parent.kill('SIGKILL');
      if (pid && isRunning(pid)) process.kill(pid, 'SIGKILL');
    }
  });
});

// On its own: it blocks this thread, and with it every test beside it.
it('a healthy child survives a pause of this process that is longer than the timeout', async (t) => {
  const { watcher, pids, options } = realWatcher(t);
  const l = await listen(watcher, folder());
  options.timeoutMs = 3000;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, options.timeoutMs + 1000);
  await new Promise((r) => setTimeout(r, PING_MS * 5));
  options.timeoutMs = LONG_MS;
  await expectReports(l, 'after.txt');
  expect(l.errors).toEqual([]);
  expect(pids).toHaveLength(1);
}, 60_000);

interface FakeChild extends WatcherHelper {
  sent: WatchRequest[];
  killed: number;
  say(m: WatchReply | Record<string, unknown> | null): void;
  exit(code: number | null, reason?: string): void;
}

function fakeWatcher(o: Partial<WatcherProcessOptions> = {}) {
  const children: FakeChild[] = [];
  const fork = (): WatcherHelper => {
    let onMsg: (m: unknown) => void = () => {};
    let onExit: (c: number | null, reason?: string) => void = () => {};
    const c: FakeChild = {
      sent: [],
      killed: 0,
      postMessage: (m) => void c.sent.push(m),
      onMessage: (cb) => (onMsg = cb),
      onExit: (cb) => (onExit = cb),
      onPid: (cb) => cb(99 + children.length),
      kill: () => {
        c.killed++;
        queueMicrotask(() => onExit(null, 'signal SIGKILL'));
      },
      say: (m) => onMsg(m),
      exit: (code, reason) => onExit(code, reason),
    };
    children.push(c);
    return c;
  };
  const watcher = new WatcherProcess({ fork, ...o });
  onTestFinished(() => watcher.dispose());
  /** A subscription that the newest child has reported ready. */
  const running = async (dir: string) => {
    const onChange = vi.fn();
    const onError = vi.fn();
    const starting = watcher.watch(dir, onChange, onError);
    const child = children.at(-1)!;
    const { id } = child.sent.at(-1) as { id: number };
    child.say({ type: 'ready', id });
    const sub = await starting;
    return { id, onChange, onError, unsubscribe: () => sub.unsubscribe() };
  };
  return { watcher, children, running };
}

describe('WatcherProcess with a fake child', () => {
  it.each(['Unable to poll: Interrupted system call', 'Unable to read: Bad file descriptor', 'Error reading from inotify: Bad file descriptor'])(
    '"%s" for one folder is an error for all: the child is killed',
    async (error) => {
      const { watcher, children, running } = fakeWatcher();
      const a = await running('/a');
      const b = await running('/b');
      const starting = watcher.watch('/c', () => {}, () => {});
      const child = children[0]!;
      // The library tells every folder.
      child.say({ type: 'watch-error', id: a.id, error });
      child.say({ type: 'watch-error', id: b.id, error });
      expect(child.killed).toBe(1);
      for (const l of [a, b]) {
        expect(l.onError).toHaveBeenCalledTimes(1);
        expect(String(l.onError.mock.calls[0]![0])).toContain(error);
      }
      await expect(starting).rejects.toBeInstanceOf(WatcherLostError);
      expect(children).toHaveLength(1);
    },
  );

  it('an error of one folder reaches only that one, once, and keeps the child', async () => {
    const { children, running } = fakeWatcher();
    const a = await running('/a');
    const b = await running('/b');
    const child = children[0]!;
    const error = 'Buffer overflow. Some events may have been lost.';
    child.say({ type: 'watch-error', id: a.id, error });
    child.say({ type: 'watch-error', id: a.id, error });
    child.say({ type: 'changed', id: b.id, paths: ['/b/x'] });
    expect(a.onError).toHaveBeenCalledTimes(1);
    expect(b.onError).not.toHaveBeenCalled();
    expect(b.onChange).toHaveBeenCalledWith(['/b/x']);
    expect(child.killed).toBe(0);
    child.exit(1);
    expect(a.onError).toHaveBeenCalledTimes(1);
    expect(b.onError).toHaveBeenCalledTimes(1);
  });

  it('ignores late messages and the exit of a replaced child, and messages it does not know', async () => {
    const { children, running } = fakeWatcher();
    const a = await running('/a');
    children[0]!.exit(1);
    const b = await running('/b');
    expect(children).toHaveLength(2);
    children[0]!.say({ type: 'changed', id: b.id, paths: ['/old'] });
    children[0]!.say({ type: 'watch-error', id: b.id, error: 'Unable to poll: x' });
    children[0]!.exit(1);
    for (const m of [null, {}, { type: 'changed', id: b.id }, { type: 'changed', id: b.id, paths: [1] }, { type: 'toString', id: b.id }]) children[1]!.say(m);
    expect(b.onChange).not.toHaveBeenCalled();
    expect(b.onError).not.toHaveBeenCalled();
    expect(a.onError).toHaveBeenCalledTimes(1);
    expect(children[1]!.killed).toBe(0);
  });

  it('logs each child with its pid, and tells why one was lost with a fixed value; the quit is not a loss', async () => {
    vi.useFakeTimers();
    try {
      const onLost = vi.fn();
      const log = { info: vi.fn(), warn: vi.fn() };
      const { watcher, children, running } = fakeWatcher({ onLost, log });
      await running('/a');
      await running('/b');
      children[0]!.exit(1);
      const { id } = await running('/a');
      children[1]!.say({ type: 'failed', id, error: 'Unable to poll: Interrupted system call' });
      await running('/a');
      await vi.advanceTimersByTimeAsync(25_001);
      await running('/a');
      await watcher.dispose();
      expect(onLost.mock.calls).toEqual([['exited'], ['backend-error'], ['not-answering']]);
      // The second line comes with the first folder a child watches, and once: the release check reads it.
      expect(log.info.mock.calls).toEqual(
        [100, 101, 102, 103].flatMap((pid) => [
          ['file watcher process started', { pid }],
          ['file watcher process is watching', { pid }],
        ]),
      );
      expect(log.warn.mock.calls.map(([, detail]) => detail as unknown)).toEqual([
        expect.objectContaining({ reason: 'exited', pid: 100 }),
        expect.objectContaining({ reason: 'backend-error', pid: 101 }),
        expect.objectContaining({ reason: 'not-answering', pid: 102 }),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a subscribe made from onError starts one new child for all', async () => {
    const { watcher, children, running } = fakeWatcher();
    const again = vi.fn(() => void watcher.watch('/again', () => {}, () => {}).catch(() => {}));
    const a = await running('/a');
    const b = await running('/b');
    a.onError.mockImplementation(() => {
      again();
      throw new Error('a mistake of the caller');
    });
    b.onError.mockImplementation(again);
    children[0]!.exit(1);
    expect(again).toHaveBeenCalledTimes(2);
    expect(children).toHaveLength(2);
    expect(children[1]!.sent.filter((m) => m.type === 'subscribe')).toHaveLength(2);
  });

  it('pings every 5 s and kills the child after 20 s without a message; any message counts', async () => {
    vi.useFakeTimers();
    try {
      const { children, running } = fakeWatcher();
      const a = await running('/a');
      const child = children[0]!;
      const pings = () => child.sent.filter((m) => m.type === 'ping').length;
      expect(child.sent[0]).toEqual({ type: 'start', mainPid: process.pid });
      for (let i = 1; i <= 10; i++) {
        await vi.advanceTimersByTimeAsync(5000);
        expect(pings()).toBe(i);
        child.say(i % 2 ? { type: 'pong' } : { type: 'changed', id: a.id, paths: ['/a/x'] });
      }
      await vi.advanceTimersByTimeAsync(20_000);
      expect(child.killed).toBe(0);
      await vi.advanceTimersByTimeAsync(5001);
      expect(child.killed).toBe(1);
      expect(a.onError).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('utilityProcessWatcherHelper', () => {
  function fakeUtilityProcess(pid: number | undefined) {
    const on = new Map<string, (arg: never) => void>();
    const child = { pid, postMessage: vi.fn(), on: (event: string, cb: (arg: never) => void) => void on.set(event, cb) };
    const fork = vi.fn(() => child);
    return { up: { fork } as unknown as UtilityProcessLike, fork, child, spawned: () => on.get('spawn')?.(undefined as never) };
  }

  afterEach(() => void vi.restoreAllMocks());

  it('kills by pid with SIGKILL, and passes only allowed environment variables', () => {
    vi.stubEnv('OIDE_TEST_SECRET', 'x');
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const { up, fork } = fakeUtilityProcess(4242);
    utilityProcessWatcherHelper(up, '/out/watch-worker.js')().kill();
    vi.unstubAllEnvs();
    expect(kill.mock.calls).toEqual([[4242, 'SIGKILL']]);
    const [entry, , options] = fork.mock.calls[0] as unknown as [string, string[], { env: Record<string, string> }];
    expect(entry).toBe('/out/watch-worker.js');
    expect(options.env).not.toHaveProperty('OIDE_TEST_SECRET');
  });

  it('says the pid once the process has one', () => {
    const { up, child, spawned } = fakeUtilityProcess(undefined);
    const onPid = vi.fn();
    utilityProcessWatcherHelper(up, '/out/watch-worker.js')().onPid(onPid);
    expect(onPid).not.toHaveBeenCalled();
    child.pid = 4242;
    spawned();
    expect(onPid.mock.calls).toEqual([[4242]]);
  });

  it('a kill before the process has a pid happens once it has', () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    const { up, child, spawned } = fakeUtilityProcess(undefined);
    utilityProcessWatcherHelper(up, '/out/watch-worker.js')().kill();
    expect(kill).not.toHaveBeenCalled();
    child.pid = 4242;
    spawned();
    expect(kill.mock.calls).toEqual([[4242, 'SIGKILL']]);
  });
});
