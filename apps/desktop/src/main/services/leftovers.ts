import { join } from 'node:path';
import {
  BRANCH_PREFIX,
  commitsNotIn,
  folderSize,
  isInside,
  isSafeRef,
  listAgentBranches,
  mergeBases,
  mergedAgentBranches,
  pathKey,
  plainFs,
  plainFsPromises,
  samePath,
  uncommittedCount,
  type FolderSize,
  type PrListItem,
  type WorktreeEntry,
  type WorktreeManager,
} from '@oide/git';
import type { AgentLeftover, AgentLeftovers, LeftoverBlock, Project } from '@oide/protocol';

/** An agent that owns a branch or a worktree folder. */
export interface LeftoverAgent {
  id: string;
  title: string;
  branch?: string | undefined;
  worktreePath?: string | undefined;
}

/** The pull requests of a project's repository, or why they could not be read. */
export interface PrLists {
  open?: PrListItem[];
  merged?: PrListItem[];
  unavailable?: boolean;
  error?: string;
}

export interface LeftoversDeps {
  worktrees: WorktreeManager;
  project(projectId: string): Project;
  /** Agents on the Wall (any status): their branches and folders are never deleted from here. */
  liveAgents(projectId: string): LeftoverAgent[];
  archivedAgents(projectId: string): LeftoverAgent[];
  /** Folders kept ready for the next agents (worktree-pool.ts): counted, never listed or deleted from here. */
  readyWorktrees?(projectId: string): string[];
  hasRemote(projectId: string): Promise<boolean>;
  /** Open and merged PRs (`gh pr list`). */
  prs(cwd: string): Promise<PrLists>;
  changed(projectId: string): void;
  log?: { warn(...args: unknown[]): void };
}

export interface LeftoverRemoveItem {
  branch?: string | undefined;
  path?: string | undefined;
  confirmSha?: string | undefined;
  discardUncommitted?: boolean | undefined;
}

export interface LeftoverRemoveResult {
  branch?: string;
  path?: string;
  ok: boolean;
  removedFolder: boolean;
  deletedBranch: boolean;
  error?: string;
}

const BLOCK_MESSAGE: Record<LeftoverBlock, string> = {
  'live-agent': 'An agent on the Agents screen works here. Remove the agent instead.',
  'open-pr': 'The branch has an open pull request.',
  'pr-unknown': "The branch is pushed and oIDE couldn't check whether it has a pull request.",
  'checked-out': 'The branch is checked out outside oIDE’s worktree folders.',
  locked: 'The worktree is locked (git worktree lock).',
};
export const leftoverBlockMessage = (b: LeftoverBlock): string => BLOCK_MESSAGE[b];

const { existsSync } = plainFs;
const { readdir } = plainFsPromises;

/**
 * Settings › Projects › Agent branches and worktrees: every local `oide/*` branch and every folder in
 * oIDE's worktree folders for a project, and a person's cleanup of them. `list` only reads; `remove` runs only
 * for the rows a person picked, and checks each one again. The one automatic delete is the orphan sweep
 * (orphan-sweep.ts, ADR 0055): folders only, inside `roots`, classified by `list`.
 */
export class LeftoversService {
  /** One remove at a time per project (a double click must not delete twice or race the list). */
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(private readonly d: LeftoversDeps) {}

  /** The folders oIDE keeps the project's worktrees in (app-data and sibling). */
  roots(p: Project): string[] {
    const roots = [this.d.worktrees.root(p.id, p.path, 'app-data'), this.d.worktrees.root(p.id, p.path, 'sibling')];
    return roots.filter((r, i) => roots.findIndex((x) => samePath(x, r)) === i);
  }

  async list(projectId: string): Promise<AgentLeftovers> {
    const p = this.d.project(projectId);
    const wm = this.d.worktrees;
    const git = wm.git(p.path);
    const roots = this.roots(p);
    const inRoots = (path: string) => roots.some((r) => !samePath(r, path) && isInside(r, path));

    const [branches, entries, base, hasRemote] = await Promise.all([listAgentBranches(git), wm.list(p.path), wm.defaultBranch(p.path), this.d.hasRemote(projectId).catch(() => false)]);
    const bases = await mergeBases(git, base);
    const [merged, remoteBranches, prs] = await Promise.all([
      mergedAgentBranches(git, bases),
      git
        .out(['for-each-ref', '--format=%(refname:short)', `refs/remotes/origin/${BRANCH_PREFIX}`])
        .then((o) => new Set(o.split(/\r?\n/).filter(Boolean).map((r) => r.replace(/^origin\//, ''))))
        .catch(() => new Set<string>()),
      hasRemote ? this.d.prs(p.path).catch((err: unknown) => ({ error: (err as Error).message }) as PrLists) : Promise.resolve(undefined),
    ]);
    const prState: AgentLeftovers['prs'] = !hasRemote ? 'no-remote' : prs?.unavailable ? 'unavailable' : prs?.error || !prs?.open ? 'failed' : 'checked';

    const ready = this.d.readyWorktrees?.(projectId) ?? [];
    const isReady = (path: string) => ready.some((r) => samePath(r, path));
    const live = this.d.liveAgents(projectId);
    const archived = this.d.archivedAgents(projectId);
    const ownerOf = (branch: string | undefined, path: string | undefined): AgentLeftover['agent'] => {
      const match = (a: LeftoverAgent) => (!!branch && a.branch === branch) || (!!path && !!a.worktreePath && samePath(a.worktreePath, path));
      const l = live.find(match);
      if (l) return { id: l.id, title: l.title, state: 'live' };
      const a = archived.find(match);
      return a ? { id: a.id, title: a.title, state: 'archived' } : undefined;
    };

    const rows: AgentLeftover[] = [];
    const byBranch = new Map<string, AgentLeftover>();
    const registered = new Set<string>();
    const mainBranch = entries.find((e) => e.main)?.branch;

    const fromEntry = (e: WorktreeEntry): AgentLeftover => {
      const branch = e.branch?.startsWith(BRANCH_PREFIX) ? e.branch : undefined;
      const row: AgentLeftover = {
        key: branch ? `branch:${branch}` : `path:${pathKey(e.path)}`,
        ...(branch ? { branch } : {}),
        path: e.path,
        folderExists: existsSync(e.path),
        registered: true,
        unmergedCount: 0,
        unmergedCommits: [],
      };
      if (e.locked) row.blocked = 'locked';
      if (!inRoots(e.path)) row.blocked = 'checked-out';
      return row;
    };
    for (const e of entries) {
      registered.add(pathKey(e.path));
      if (e.main || e.bare || isReady(e.path)) continue;
      // oIDE's folders, or any worktree on an agent branch (so its branch row says where it is checked out).
      if (!inRoots(e.path) && !e.branch?.startsWith(BRANCH_PREFIX)) continue;
      const row = fromEntry(e);
      rows.push(row);
      if (row.branch) byBranch.set(row.branch, row);
    }
    for (const b of branches) {
      let row = byBranch.get(b.branch);
      if (!row) {
        row = { key: `branch:${b.branch}`, branch: b.branch, folderExists: false, registered: false, unmergedCount: 0, unmergedCommits: [] };
        if (mainBranch === b.branch) row.blocked = 'checked-out';
        rows.push(row);
        byBranch.set(b.branch, row);
      }
      row.sha = b.sha;
      row.lastCommitAt = b.committedAt;
    }
    // Folders in oIDE's worktree folders that git no longer knows.
    for (const root of roots) {
      let names: string[];
      try {
        names = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
      } catch {
        continue;
      }
      for (const name of names) {
        const path = join(root, name);
        if (registered.has(pathKey(path)) || isReady(path)) continue;
        rows.push({ key: `path:${pathKey(path)}`, path, folderExists: true, registered: false, unmergedCount: 0, unmergedCommits: [] });
      }
    }

    const openPr = new Map<string, PrListItem>();
    for (const pr of prs?.open ?? []) if (!openPr.has(pr.headRefName)) openPr.set(pr.headRefName, pr);
    const mergedPr = new Map<string, PrListItem[]>();
    for (const pr of prs?.merged ?? []) mergedPr.set(pr.headRefName, [...(mergedPr.get(pr.headRefName) ?? []), pr]);

    await Promise.all(
      rows.map(async (row) => {
        const agent = ownerOf(row.branch, row.path);
        if (agent) row.agent = agent;
        if (agent?.state === 'live') row.blocked = 'live-agent';
        if (row.branch && row.sha) {
          const open = openPr.get(row.branch);
          const mergedBy = mergedPr.get(row.branch)?.find((pr) => pr.headRefOid === row.sha);
          if (open) {
            row.pr = { number: open.number, state: open.state, ...(open.url ? { url: open.url } : {}) };
            row.blocked ??= 'open-pr';
          } else if (mergedBy) {
            row.pr = { number: mergedBy.number, state: mergedBy.state, ...(mergedBy.url ? { url: mergedBy.url } : {}) };
          }
          if (merged.has(row.branch)) {
            row.merged = true;
            row.mergedBy = 'git';
          } else if (mergedBy) {
            row.merged = true;
            row.mergedBy = 'pr';
          } else {
            row.merged = false;
            const lost = await commitsNotIn(git, row.branch, bases).catch(() => undefined);
            if (lost) {
              row.unmergedCount = lost.count;
              row.unmergedCommits = lost.commits;
            }
          }
          if (prState !== 'checked' && prState !== 'no-remote' && remoteBranches.has(row.branch)) row.blocked ??= 'pr-unknown';
        }
        if (row.path && row.registered && row.folderExists && row.blocked !== 'live-agent') {
          const n = await uncommittedCount(row.path).catch(() => undefined);
          if (n !== undefined) row.uncommitted = n;
        }
      }),
    );

    // Oldest first (stray folders without a date lead): what has been idle longest is what to clean.
    rows.sort((a, b) => (a.lastCommitAt ?? 0) - (b.lastCommitAt ?? 0) || a.key.localeCompare(b.key));
    return { base, prs: prState, roots, rows, ...(ready.length ? { ready: ready.length } : {}) };
  }

  /** Bytes of one folder the list shows (oIDE's worktree folders, or a registered worktree). */
  async size(projectId: string, path: string): Promise<FolderSize> {
    const p = this.d.project(projectId);
    const inRoots = this.roots(p).some((r) => !samePath(r, path) && isInside(r, path));
    const registered = !inRoots && (await this.d.worktrees.list(p.path)).some((e) => !e.main && samePath(e.path, path));
    if (!inRoots && !registered) throw new LeftoverError('That folder is not one of this project’s worktrees.');
    return folderSize(path);
  }

  remove(projectId: string, items: LeftoverRemoveItem[]): Promise<LeftoverRemoveResult[]> {
    return this.exclusive(projectId, () => this.removeUnlocked(projectId, items));
  }

  /** Run `fn` while no other remove of the project runs (a person's, or the automatic orphan sweep: orphan-sweep.ts). */
  async exclusive<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(projectId) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    this.locks.set(projectId, run);
    try {
      return await run;
    } finally {
      if (this.locks.get(projectId) === run) this.locks.delete(projectId);
    }
  }

  private async removeUnlocked(projectId: string, items: LeftoverRemoveItem[]): Promise<LeftoverRemoveResult[]> {
    const p = this.d.project(projectId);
    // Read again, PRs included: the rows the person saw may be stale (an agent started, a PR opened).
    const { rows } = await this.list(projectId);
    const roots = this.roots(p);
    const git = this.d.worktrees.git(p.path);
    const results: LeftoverRemoveResult[] = [];
    let any = false;
    for (const item of items) {
      const res: LeftoverRemoveResult = { ...(item.branch ? { branch: item.branch } : {}), ...(item.path ? { path: item.path } : {}), ok: false, removedFolder: false, deletedBranch: false };
      results.push(res);
      const row = item.branch ? rows.find((r) => r.branch === item.branch) : item.path ? rows.find((r) => r.path && samePath(r.path, item.path!)) : undefined;
      const why = refusal(row, item);
      if (why) {
        res.error = why;
        continue;
      }
      try {
        const folder = row!.path;
        if (folder && (row!.registered || row!.folderExists)) {
          // Only inside oIDE's own worktree folders (rows outside them are blocked; this is the backstop).
          if (!roots.some((r) => !samePath(r, folder) && isInside(r, folder))) throw new Error('The folder is outside oIDE’s worktree folders.');
          await this.d.worktrees.remove(p.path, folder, { force: true });
          res.removedFolder = true;
          any = true;
        }
        if (item.branch) {
          if (!item.branch.startsWith(BRANCH_PREFIX) || !isSafeRef(item.branch)) throw new Error('Not an agent branch.');
          await git.run(['branch', '-D', '--', item.branch]);
          res.deletedBranch = true;
          any = true;
        }
        res.ok = true;
      } catch (err) {
        res.error = (err as Error).message.slice(0, 500);
        this.d.log?.warn('leftover cleanup failed', { branch: item.branch, path: item.path, error: (err as Error).message });
      }
    }
    if (any) {
      await this.d.worktrees.prune(p.path).catch(() => undefined);
      this.d.changed(projectId);
    }
    return results;
  }
}

export class LeftoverError extends Error {}

/** Why an item may not be deleted now, or undefined when it may. */
export function refusal(row: AgentLeftover | undefined, item: LeftoverRemoveItem): string | undefined {
  if (!item.branch && !item.path) return 'Nothing to delete.';
  if (!row) return 'It is no longer there. Refresh the list.';
  if (item.branch && item.path && (!row.path || !samePath(row.path, item.path))) return 'The branch and folder do not belong together. Refresh the list.';
  if (row.blocked) return BLOCK_MESSAGE[row.blocked];
  if (item.branch && row.merged !== true) {
    if (!item.confirmSha) return row.unmergedCount === 1 ? `1 commit on ${item.branch} is not merged. Confirm deleting it.` : `${row.unmergedCount || 'Some'} commits on ${item.branch} are not merged. Confirm deleting them.`;
    if (item.confirmSha !== row.sha) return `${item.branch} has new commits since the list was read. Refresh the list and confirm again.`;
  }
  const folderGoes = !!row.path && row.folderExists && (!!item.branch || !!item.path);
  if (folderGoes && (row.uncommitted ?? 0) > 0 && !item.discardUncommitted) return `The folder has ${row.uncommitted} file${row.uncommitted === 1 ? '' : 's'} with uncommitted changes. Confirm discarding them.`;
  return undefined;
}
