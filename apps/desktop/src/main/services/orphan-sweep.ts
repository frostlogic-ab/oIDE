import { join } from 'node:path';
import { isInside, plainFsPromises, samePath } from '@oide/git';
import type { AgentLeftover, Project } from '@oide/protocol';
import type { LeftoversService } from './leftovers.js';

/** At most one pass per project per hour: the list asks git (a process per row) and gh for pull requests. */
export const ORPHAN_SWEEP_INTERVAL_MS = 60 * 60_000;
/**
 * A folder changed this recently is never swept: a worktree being created (`git worktree add` running, an agent not
 * yet holding its path, a ready worktree not yet in the pool) looks like an orphan for a moment.
 */
export const ORPHAN_MIN_AGE_MS = 60 * 60_000;

export interface OrphanSweepDeps {
  leftovers: LeftoversService;
  /** The open projects (trusted or not: deleting a folder runs no project code, ADR 0055). */
  projects(): Project[];
  /** Settings › Agents › Clean up worktrees: `never` sweeps nothing. */
  cleanup(): 'right-away' | 'after-7-days' | 'never';
  /**
   * Whether the archived agent still keeps this folder: its worktree there was not removed yet (waiting for its After
   * 7 days time, kept by Discard, a delete running). False when its worktree went (`worktreeRemoved`) or is elsewhere.
   */
  archivedKeeps(agentId: string, path: string): boolean;
  /** Checked again right before each delete: an agent on the Wall or a ready worktree now uses the folder. */
  inUse(projectId: string, path: string): boolean;
  /** The folder is in the cleanup queue already (reliability/cleanup-queue.ts): that one finishes it. */
  queued?(path: string): boolean;
  /**
   * Delete one folder, never its branch: `AgentsService.deleteWorktreeFolder(projectPath, path, false)` in the app
   * (`WorktreeManager.remove(force)`, the cleanup queue when it fails).
   */
  deleteFolder(projectPath: string, path: string): Promise<void>;
  /** `git worktree prune` after the deletes. */
  prune(projectPath: string): Promise<unknown>;
  /** A pass that removed or failed to remove something (telemetry `worktree_orphans_swept`). */
  swept?(result: OrphanSweepResult): void;
  now?(): number;
  log?: { warn(...args: unknown[]): void; debug?(...args: unknown[]): void };
}

export interface OrphanSweepResult {
  projectId: string;
  /** Folders deleted: git no longer listed them / registered worktrees. */
  removed: string[];
  unregistered: number;
  registered: number;
  failed: number;
}

/**
 * Why a row of `LeftoversService.list` may not be swept without a person, or undefined when it may (ADR 0055). Only
 * folders inside the roots; never one with a blocked reason (live agent, open or unknown PR, checked out, locked), with
 * uncommitted files or an unknown count, or that an archived agent still keeps. Branches are never part of it.
 */
export function orphanRefusal(row: AgentLeftover, roots: string[], archivedKeeps: (agentId: string, path: string) => boolean): string | undefined {
  const path = row.path;
  if (!path || !row.folderExists) return 'no folder';
  if (!roots.some((r) => !samePath(r, path) && isInside(r, path))) return 'outside the worktree roots';
  if (row.blocked) return row.blocked;
  if (row.agent?.state === 'live') return 'live-agent';
  if (row.agent?.state === 'archived' && archivedKeeps(row.agent.id, path)) return 'archived agent keeps it';
  if (row.registered && row.uncommitted !== 0) return 'uncommitted files';
  return undefined;
}

/**
 * The automatic orphan sweep (ADR 0055): worktree folders in oIDE's two worktree roots that no agent and no ready
 * worktree owns any more, deleted without a person. Run per open project on the cleanup tick, at most once an hour
 * per project, never with Clean up worktrees set to Never. Folders only: branches (and their unmerged commits) stay.
 */
export class OrphanSweep {
  private readonly lastAt = new Map<string, number>();
  private running: Promise<OrphanSweepResult[]> | undefined;
  private stopped = false;

  constructor(private readonly d: OrphanSweepDeps) {}

  /** Every open project whose last pass is an hour old. One run at a time; a second call shares it. */
  sweep(): Promise<OrphanSweepResult[]> {
    if (this.running) return this.running;
    const p = this.sweepAll().finally(() => {
      if (this.running === p) this.running = undefined;
    });
    this.running = p;
    return p;
  }

  stop(): void {
    this.stopped = true;
  }

  private async sweepAll(): Promise<OrphanSweepResult[]> {
    const out: OrphanSweepResult[] = [];
    if (this.d.cleanup() === 'never') return out;
    for (const p of this.d.projects()) {
      if (this.stopped) break;
      const now = this.now();
      if (now - (this.lastAt.get(p.id) ?? -Infinity) < ORPHAN_SWEEP_INTERVAL_MS) continue;
      this.lastAt.set(p.id, now);
      try {
        out.push(await this.sweepProject(p.id));
      } catch (err) {
        this.d.log?.warn('orphan worktree sweep failed', { project: p.id, error: err instanceof Error ? err.message : err });
      }
    }
    return out;
  }

  /** One project's pass, now (no hourly limit; Clean up worktrees Never still sweeps nothing). */
  async sweepProject(projectId: string): Promise<OrphanSweepResult> {
    const result: OrphanSweepResult = { projectId, removed: [], unregistered: 0, registered: 0, failed: 0 };
    if (this.d.cleanup() === 'never') return result;
    const project = this.d.projects().find((p) => p.id === projectId);
    if (!project) return result;
    const lo = this.d.leftovers;
    const roots = lo.roots(project);
    // Nothing in the roots: no git or gh to ask.
    if (!(await anyFolder(roots))) return result;
    await lo.exclusive(projectId, async () => {
      const { rows } = await lo.list(projectId);
      const now = this.now();
      for (const row of rows) {
        if (this.stopped) break;
        const path = row.path;
        if (!path || orphanRefusal(row, roots, (id, at) => this.d.archivedKeeps(id, at))) continue;
        if (this.d.queued?.(path) || this.d.inUse(projectId, path)) continue;
        if (!row.registered && (await isRepository(path))) continue;
        if (!(await oldEnough(path, now))) continue;
        try {
          await this.d.deleteFolder(project.path, path);
          result.removed.push(path);
          if (row.registered) result.registered++;
          else result.unregistered++;
        } catch (err) {
          result.failed++;
          this.d.log?.warn('orphan worktree folder could not be deleted', { project: projectId, error: err instanceof Error ? err.message : err });
        }
      }
      if (result.removed.length) await this.d.prune(project.path).catch(() => undefined);
    });
    if (result.removed.length || result.failed) this.d.swept?.(result);
    return result;
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }
}

async function anyFolder(roots: string[]): Promise<boolean> {
  for (const root of roots) {
    const entries = await plainFsPromises.readdir(root, { withFileTypes: true }).catch(() => []);
    if (entries.some((e) => e.isDirectory())) return true;
  }
  return false;
}

/** A folder holding a repository of its own (a `.git` folder, not a worktree's `.git` file): someone's clone, never swept. */
async function isRepository(path: string): Promise<boolean> {
  const st = await plainFsPromises.stat(join(path, '.git')).catch(() => undefined);
  return !!st?.isDirectory();
}

async function oldEnough(path: string, now: number): Promise<boolean> {
  const st = await plainFsPromises.stat(path).catch(() => undefined);
  return !!st && now - st.mtimeMs >= ORPHAN_MIN_AGE_MS;
}
