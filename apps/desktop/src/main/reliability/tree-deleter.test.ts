import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { TREE_DELETE_WORKER_SOURCE, WorktreeManager, isLockError, type TreeDeleteRequest } from '@oide/git';
import { CleanupQueue, CleanupScheduler, isLockedFileError, isRetryableDeleteError } from './cleanup-queue.js';
import { HELPER_EXITED, TreeDeleter, nodeDeleteHelper, type DeleteHelper } from './tree-deleter.js';

// Plain Node runs the worker from source: `.js` imports resolve to `.ts` (test/setup/ts-resolve.mjs).
const HOOK = new URL('../../../../../test/setup/ts-resolve.mjs', import.meta.url).href;
const realHelper = () => nodeDeleteHelper(TREE_DELETE_WORKER_SOURCE, { execArgv: ['--import', HOOK] });

// Tests must not depend on the developer's global git config.
const gitHome = mkdtempSync(join(tmpdir(), 'oide-tree-del-home-'));
writeFileSync(join(gitHome, 'gitconfig'), '');
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: join(gitHome, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' };
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const made: string[] = [gitHome];
const deleters: TreeDeleter[] = [];
function tempDir(prefix = 'oide-tree-del-'): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
}
function write(root: string, rel: string, content = 'x'): void {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, content);
}
function deleter(o: Partial<ConstructorParameters<typeof TreeDeleter>[0]> = {}): TreeDeleter {
  const d = new TreeDeleter({ trashDir: join(tempDir(), 'worktree-trash'), ...o });
  deleters.push(d);
  return d;
}
function makeRepo(): string {
  const repo = tempDir('oide-tree-del-repo-');
  sh(repo, 'init', '-q', '-b', 'main');
  write(repo, '.gitignore', 'node_modules/\n');
  write(repo, 'a.txt', 'a\n');
  sh(repo, 'add', '.');
  sh(repo, 'commit', '-q', '-m', 'init');
  return repo;
}
/** A pnpm-like `node_modules`: many files, a junction inside the tree and one to a folder outside it. */
function nodeModules(wt: string, outside: string, files = 200): void {
  for (let i = 0; i < files; i++) write(wt, `node_modules/.pnpm/pkg${i % 20}/f${i}.js`);
  mkdirSync(join(wt, 'node_modules', 'linked'), { recursive: true });
  symlinkSync(join(wt, 'node_modules', '.pnpm', 'pkg0'), join(wt, 'node_modules', 'linked', 'pkg'), 'junction');
  symlinkSync(outside, join(wt, 'node_modules', 'external'), 'junction');
}

/** A helper that answers only when told to (or never), and can "crash". */
function fakeHelper() {
  const requests: TreeDeleteRequest[] = [];
  let onMsg: ((m: unknown) => void) | undefined;
  let onExit: ((code: number | null) => void) | undefined;
  let forks = 0;
  let kills = 0;
  const fork = (): DeleteHelper => {
    forks++;
    return {
      postMessage: (m) => void requests.push(m),
      onMessage: (cb) => void (onMsg = cb),
      onExit: (cb) => void (onExit = cb),
      kill: () => void kills++,
    };
  };
  return {
    fork,
    requests,
    get forks() {
      return forks;
    },
    get kills() {
      return kills;
    },
    reply: (m: unknown) => onMsg?.(m),
    crash: (code: number | null) => onExit?.(code),
  };
}

afterEach(() => {
  for (const d of deleters.splice(0)) d.dispose();
});
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('TreeDeleter (folder-delete helper process)', () => {
  it('deletes a tree in the helper without following a node_modules junction out of it, and a non-ASCII path', async () => {
    const outside = join(tempDir(), 'outside');
    write(outside, 'keep.txt', 'keep');
    const root = join(tempDir(), 'Zoë 文档', 'wt');
    nodeModules(root, outside);
    const d = deleter({ fork: realHelper() });
    await d.deleteInPlace(root);
    expect(existsSync(root)).toBe(false);
    // Through the junction would have deleted this.
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('keep');
  }, 30_000);

  it('sends the delete error back with its code, so lock and retry checks still work', async () => {
    const h = fakeHelper();
    const d = deleter({ fork: h.fork });
    const p = d.deleteInPlace('/some/where', { retries: 2, delayMs: 10 });
    expect(h.requests).toEqual([{ id: 1, path: '/some/where', retries: 2, delayMs: 10 }]);
    h.reply({ id: 1, ok: false, ms: 5, error: { message: "EBUSY: resource busy or locked, rmdir '/some/where'", code: 'EBUSY' } });
    const err = await p.catch((e: unknown) => e);
    expect(isLockError(err)).toBe(true);
    expect(isRetryableDeleteError(err)).toBe(true);
    expect((err as NodeJS.ErrnoException).code).toBe('EBUSY');
  });

  it('rejects (never hangs) when the helper crashes mid-delete; the error is worth queuing; the next delete starts a new helper', async () => {
    const h = fakeHelper();
    const d = deleter({ fork: h.fork });
    const p = d.deleteInPlace('/a');
    h.crash(null);
    const err = await p.catch((e: unknown) => e);
    expect((err as NodeJS.ErrnoException).code).toBe(HELPER_EXITED);
    expect(String((err as Error).message)).toMatch(/folder-delete helper stopped/);
    expect(isRetryableDeleteError(err)).toBe(true);
    expect(isLockedFileError(err)).toBe(false);
    const q = new CleanupQueue(tempDir());
    if (isRetryableDeleteError(err)) q.schedule('/a');
    expect(q.list().map((e) => e.path)).toEqual(['/a']);

    const again = d.deleteInPlace('/b');
    expect(h.forks).toBe(2);
    h.reply({ id: 2, ok: true, ms: 1 });
    await again;
  });

  it('rejects when a real helper process is killed mid-delete', async () => {
    const root = join(tempDir(), 'wt');
    for (let i = 0; i < 3000; i++) write(root, `node_modules/p${i % 50}/f${i}.js`);
    let child: DeleteHelper | undefined;
    const fork = realHelper();
    const d = deleter({
      fork: () => {
        child = fork();
        return child;
      },
    });
    const p = d.deleteInPlace(root);
    child!.kill();
    const err = await p.catch((e: unknown) => e);
    expect((err as NodeJS.ErrnoException).code).toBe(HELPER_EXITED);
  }, 30_000);

  it('stops an idle helper and starts it again for the next delete', async () => {
    const h = fakeHelper();
    const d = deleter({ fork: h.fork, idleMs: 10 });
    const p = d.deleteInPlace('/a');
    h.reply({ id: 1, ok: true, ms: 1 });
    await p;
    await new Promise((r) => setTimeout(r, 40));
    expect(h.kills).toBe(1);
    const q = d.deleteInPlace('/b');
    expect(h.forks).toBe(2);
    h.reply({ id: 2, ok: true, ms: 1 });
    await q;
  });

  it('without a helper deletes in this process, in place (no trash)', async () => {
    const root = join(tempDir(), 'wt');
    write(root, 'a/b.txt');
    const d = deleter();
    await d.deleteTree(root);
    expect(existsSync(root)).toBe(false);
    expect(existsSync(d.trashDir)).toBe(false);
  });
});

describe('WorktreeManager with the TreeDeleter', () => {
  it('frees the worktree path, prunes it and deletes the branch before the background delete finishes', async () => {
    const repo = makeRepo();
    const outside = join(tempDir(), 'outside');
    write(outside, 'keep.txt', 'keep');
    const h = fakeHelper();
    const d = deleter({ fork: h.fork });
    const wm = new WorktreeManager({ appDataDir: tempDir('oide-appdata-'), deleteTree: (p, o) => d.deleteTree(p, o) });
    const wt = await wm.create({ projectPath: repo, projectId: 'p1', agentSlug: 'big', base: 'main' });
    nodeModules(wt.path, outside);

    await wm.remove(repo, wt.path, { force: true, deleteBranch: true });
    // The helper has not answered yet: the folder sits in the trash, the worktree is gone for git.
    expect(existsSync(wt.path)).toBe(false);
    expect(await wm.list(repo)).toHaveLength(1);
    expect(sh(repo, 'branch', '--list', wt.branch).trim()).toBe('');
    expect(h.requests).toHaveLength(1);
    const trashed = h.requests[0]!.path;
    expect(d.isTrash(trashed)).toBe(true);
    expect(existsSync(join(trashed, 'node_modules', '.pnpm', 'pkg0', 'f0.js'))).toBe(true);

    h.reply({ id: 1, ok: true, ms: 1 });
    await d.idle();
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('keep');
  });

  it('end to end with a real helper: the trash folder is deleted, junction targets kept', async () => {
    const repo = makeRepo();
    const outside = join(tempDir(), 'outside');
    write(outside, 'keep.txt', 'keep');
    const d = deleter({ fork: realHelper() });
    const wm = new WorktreeManager({ appDataDir: tempDir('oide-appdata-'), deleteTree: (p, o) => d.deleteTree(p, o) });
    const wt = await wm.create({ projectPath: repo, projectId: 'p1', agentSlug: 'real', base: 'main' });
    nodeModules(wt.path, outside, 1000);
    await wm.remove(repo, wt.path, { force: true, deleteBranch: true });
    expect(existsSync(wt.path)).toBe(false);
    await d.idle();
    expect(readdirSync(d.trashDir)).toEqual([]);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('keep');
  }, 30_000);

  it('a trashed folder that cannot be deleted goes to the cleanup queue', async () => {
    const h = fakeHelper();
    const userData = tempDir();
    const q = new CleanupQueue(userData);
    const d = deleter({ fork: h.fork, onTrashFailed: (p, err) => isRetryableDeleteError(err) && q.schedule(p, undefined, { lastError: 'locked' }) });
    const root = join(tempDir(), 'wt');
    write(root, 'a.txt');
    await d.deleteTree(root);
    h.reply({ id: 1, ok: false, ms: 1, error: { message: 'EBUSY: resource busy or locked', code: 'EBUSY' } });
    await d.idle();
    const pending = JSON.parse(readFileSync(join(userData, 'pending-cleanup.json'), 'utf8')) as Array<{ path: string }>;
    expect(pending.map((e) => e.path)).toEqual([h.requests[0]!.path]);
    expect(d.isTrash(pending[0]!.path)).toBe(true);
  });

  it.skipIf(process.platform !== 'win32')('a folder a program holds open is deleted in place and its lock error lands in pending-cleanup.json', async () => {
    const repo = makeRepo();
    const userData = tempDir();
    const q = new CleanupQueue(userData);
    const d = deleter({ fork: realHelper() });
    const wm = new WorktreeManager({ appDataDir: tempDir('oide-appdata-'), deleteTree: (p, o) => d.deleteTree(p, o) });
    const wt = await wm.create({ projectPath: repo, projectId: 'p1', agentSlug: 'held', base: 'main' });
    const inner = join(wt.path, 'node_modules', 'a', 'pkg');
    mkdirSync(inner, { recursive: true });
    // A program with its current directory inside the worktree (a terminal, a dev server).
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { cwd: inner, stdio: 'ignore', windowsHide: true });
    try {
      await new Promise((r) => setTimeout(r, 300));
      const err = await wm.remove(repo, wt.path, { force: true, deleteBranch: true, retries: 1, delayMs: 50 }).catch((e: unknown) => e);
      expect(isLockError(err)).toBe(true);
      // What AgentsService does with it.
      if (existsSync(wt.path) && isRetryableDeleteError(err)) q.schedule(wt.path, repo, { lastError: isLockedFileError(err) ? 'locked' : 'denied' });
      const pending = JSON.parse(readFileSync(join(userData, 'pending-cleanup.json'), 'utf8')) as Array<{ path: string; lastError: string }>;
      expect(pending).toEqual([expect.objectContaining({ path: wt.path, lastError: 'locked' })]);
      expect(existsSync(d.trashDir) ? readdirSync(d.trashDir) : []).toEqual([]);
    } finally {
      child.kill();
      await new Promise((r) => (child.exitCode !== null ? r(null) : child.once('exit', r)));
    }
    // The queue's retry goes through the helper too.
    const q2 = new CleanupQueue(userData, { rm: (p) => d.deleteInPlace(p, { retries: 0 }) });
    const r = await q2.runPending();
    expect(r.removed).toEqual([wt.path]);
    expect(existsSync(wt.path)).toBe(false);
  }, 30_000);

  it('at the next start, deletes what a quit left in the trash (skipping queued folders)', async () => {
    const trashDir = join(tempDir(), 'worktree-trash');
    write(join(trashDir, 'big~abc'), 'node_modules/x/y.js');
    write(join(trashDir, 'held~def'), 'z.txt');
    const d = deleter({ fork: realHelper(), trashDir });
    expect(await d.sweepTrash((p) => p.endsWith('held~def'))).toBe(1);
    await d.idle();
    expect(readdirSync(trashDir)).toEqual(['held~def']);
  }, 30_000);

  it('a trash folder a helper exit left behind is swept on a cleanup tick, not only at start, and never deleted twice at once', async () => {
    const h = fakeHelper();
    const trashDir = join(tempDir(), 'worktree-trash');
    const failed: unknown[] = [];
    const d = deleter({ fork: h.fork, trashDir, onTrashFailed: (_p, err) => void failed.push(err) });
    const wt = join(tempDir(), 'agent-wt');
    write(wt, 'node_modules/x.js');
    await d.deleteTree(wt);
    // The path is free at once; the helper exits before the trash folder is deleted.
    expect(existsSync(wt)).toBe(false);
    const [trashed] = readdirSync(trashDir);
    expect(h.requests).toEqual([{ id: 1, path: join(trashDir, trashed!) }]);
    h.crash(1);
    await d.idle();
    expect((failed[0] as NodeJS.ErrnoException).code).toBe(HELPER_EXITED);
    expect(readdirSync(trashDir)).toEqual([trashed]);

    // The next 5-minute tick, while oIDE keeps running: a new helper deletes it.
    const queue = new CleanupQueue(tempDir());
    const s = new CleanupScheduler({ queue, sweep: () => d.sweepTrash((p) => queue.find(p) !== undefined) });
    await s.tick();
    expect(h.forks).toBe(2);
    expect(h.requests.slice(1)).toEqual([{ id: 2, path: join(trashDir, trashed!) }]);
    // A tick while that delete runs starts no second one.
    await s.tick();
    expect(h.requests).toHaveLength(2);
    h.reply({ id: 2, ok: true, ms: 1 });
    await d.idle();
    // A queued trash folder is the queue's: the sweep leaves it alone.
    queue.schedule(join(trashDir, trashed!));
    await s.tick();
    expect(h.requests).toHaveLength(2);
  });

  it('sweepTrash does nothing once disposed', async () => {
    const trashDir = join(tempDir(), 'worktree-trash');
    write(join(trashDir, 'left~abc'), 'f.txt');
    const d = deleter({ fork: fakeHelper().fork, trashDir });
    d.dispose();
    expect(await d.sweepTrash()).toBe(0);
  });
});
