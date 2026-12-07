/**
 * Entry of oIDE's folder-delete helper process (Electron `utilityProcess` in the app,
 * `child_process.fork` in tests). It runs `removeTree` for main, so a recursive delete of a large
 * worktree (tens of thousands of `node_modules` files) fills this process's libuv thread pool, not
 * the main process's: artifact previews and every other file read in main go on meanwhile
 * (docs/wiki/pages/git-worktrees.md, "How a worktree is deleted").
 *
 * Only `node:` imports and remove-tree.ts (no Electron, no other package), so bundlers can emit it as
 * its own entry. Not exported from index.ts: importing it starts listening.
 */
import { removeTree, type TreeDeleteReply, type TreeDeleteRequest } from './remove-tree.js';

interface Port {
  send(msg: TreeDeleteReply): void;
  onMessage(cb: (msg: unknown) => void): void;
}

interface ParentPortLike {
  postMessage(msg: unknown): void;
  on(event: 'message', cb: (e: { data: unknown }) => void): void;
}

function connect(): Port | undefined {
  const pp = (process as unknown as { parentPort?: ParentPortLike }).parentPort;
  if (pp) return { send: (m) => pp.postMessage(m), onMessage: (cb) => pp.on('message', (e) => cb(e.data)) };
  if (process.send) {
    // Forked by plain Node: end with the parent.
    process.on('disconnect', () => process.exit(0));
    return {
      send: (m) => {
        if (process.connected) process.send?.(m);
      },
      onMessage: (cb) => process.on('message', cb),
    };
  }
  return undefined;
}

function isRequest(m: unknown): m is TreeDeleteRequest {
  const r = m as Partial<TreeDeleteRequest> | null;
  return !!r && typeof r.id === 'number' && typeof r.path === 'string' && r.path.length > 0 && (r.retries === undefined || typeof r.retries === 'number') && (r.delayMs === undefined || typeof r.delayMs === 'number');
}

const port = connect();
port?.onMessage((m) => {
  if (!isRequest(m)) return;
  const started = Date.now();
  removeTree(m.path, { retries: m.retries, delayMs: m.delayMs }).then(
    () => port.send({ id: m.id, ok: true, ms: Date.now() - started }),
    (err: unknown) => {
      const e = err as { message?: unknown; code?: unknown; name?: unknown } | null;
      port.send({
        id: m.id,
        ok: false,
        ms: Date.now() - started,
        error: { message: String(e?.message ?? err), ...(typeof e?.code === 'string' ? { code: e.code } : {}), ...(typeof e?.name === 'string' ? { name: e.name } : {}) },
      });
    },
  );
});
