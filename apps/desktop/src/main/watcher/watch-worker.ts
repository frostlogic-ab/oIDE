/**
 * Entry of oIDE's file watcher process (Electron `utilityProcess` or a plain Node child process, ADR 0071): the only
 * place `@parcel/watcher` runs. Its native code can block the calling thread forever, so main (watcher-process.ts)
 * pings this process and kills it when it stops answering. It ends with oIDE, also while it is blocked.
 */
import { Worker } from 'node:worker_threads';
import type { AsyncSubscription } from '@parcel/watcher';
import { type WatchReply, watchRequestSchema } from './watch-messages.js';

interface ParentPortLike {
  postMessage(msg: unknown): void;
  on(event: 'message', cb: (e: { data: unknown }) => void): void;
  on(event: 'close', cb: () => void): void;
}

/** Not `process.exit`: that waits for native threads, and one of them may be stuck. There is nothing to save. */
const end = () => process.kill(process.pid, 'SIGKILL');

const pp = (process as unknown as { parentPort?: ParentPortLike }).parentPort;
const send = (m: WatchReply) => {
  if (pp) pp.postMessage(m);
  // A failed send means that main is gone: `disconnect` follows.
  else if (process.connected) process.send?.(m, undefined, undefined, () => {});
};
const onMessage = (cb: (m: unknown) => void) => {
  if (pp) {
    pp.on('close', end);
    pp.on('message', (e) => cb(e.data));
  } else {
    process.on('disconnect', end);
    process.on('message', cb);
  }
};

/**
 * A blocked main thread never sees the channel close, so a thread of its own looks whether oIDE still runs. oIDE's pid
 * comes from oIDE: an Electron utility process may have another parent. As text, so the build needs no second entry.
 */
const GUARD = `
const { workerData } = require('node:worker_threads');
setInterval(() => {
  try {
    process.kill(workerData, 0);
  } catch (err) {
    if (err.code === 'ESRCH') process.kill(process.pid, 'SIGKILL');
  }
}, 1000);`;

let guard: Worker | undefined;
function guardAgainst(mainPid: number): void {
  if (guard) return;
  guard = new Worker(GUARD, { eval: true, workerData: mainPid, execArgv: [] });
  // Without the thread the closing channel still ends this process; not a reason to stop watching.
  guard.on('error', () => {});
  guard.unref();
}

const message = (err: unknown) => String((err as Error)?.message ?? err).slice(0, 500);

/**
 * No `.git` or `node_modules`. On Windows the native backend is named: the default probes watchman through cmd, which prints
 * "'watchman' is not recognized" on every start. An error means that events were lost; the library drops its callbacks after most.
 * On Windows it ends before the library's own thread watches the folder: what changes in between is never reported.
 */
async function subscribe(id: number, dir: string): Promise<AsyncSubscription> {
  const watcher = await import('@parcel/watcher');
  return watcher.subscribe(
    dir,
    (err, events) => {
      if (err) send({ type: 'watch-error', id, error: message(err) });
      else send({ type: 'changed', id, paths: events.map((e) => e.path) });
    },
    { ignore: ['.git', 'node_modules', '**/.git/**', '**/node_modules/**'], ...(process.platform === 'win32' ? { backend: 'windows' as const } : {}) },
  );
}

const subs = new Map<number, Promise<AsyncSubscription>>();

onMessage((raw) => {
  const parsed = watchRequestSchema.safeParse(raw);
  if (!parsed.success) return;
  const m = parsed.data;
  if (m.type === 'start') guardAgainst(m.mainPid);
  else if (m.type === 'ping') send({ type: 'pong' });
  else if (m.type === 'subscribe') {
    if (subs.has(m.id)) return;
    const sub = subscribe(m.id, m.dir);
    subs.set(m.id, sub);
    sub.then(
      () => send({ type: 'ready', id: m.id }),
      (err: unknown) => {
        subs.delete(m.id);
        send({ type: 'failed', id: m.id, error: message(err) });
      },
    );
  } else {
    const sub = subs.get(m.id);
    subs.delete(m.id);
    // Also after an error: main only waits for the folder to be let go.
    const done = () => send({ type: 'unsubscribed', id: m.id });
    Promise.resolve(sub?.then((s) => s.unsubscribe())).then(done, done);
  }
});
