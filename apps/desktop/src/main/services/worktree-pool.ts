import { existsSync } from 'node:fs';
import { WorktreeInUseError, isInside, pathKey, samePath, uncommittedCount, type CreateWorktreeOptions, type CreatedWorktree, type WorktreeManager } from '@oide/git';
import { Id, worktreePoolOf, type AgentSpec, type ReadyWorktrees, type Settings } from '@oide/protocol';
import { z } from 'zod';

/**
 * Warm worktrees (wiki git-worktrees.md › Warm worktrees): where a finished builder's worktree would be
 * deleted, it is emptied and kept for the project's next builder, with its ignored files (`node_modules`, `.venv`), so
 * the next setup is an incremental install instead of one from nothing.
 *
 * - Into the pool (`put`): a builder archived as merged, or discarded with nothing uncommitted, whose setup did not
 *   fail, while the project keeps fewer than Settings › Projects › "Keep up to N ready worktrees". Under the agent's
 *   push queue: `WorktreeManager.recycle`. Anything that does not fit, or fails, is deleted as before.
 * - Out of it (`take`): the oldest one, for a new builder of a trusted project (`WorktreeManager.adopt`). It leaves
 *   the list before git touches it; when git refuses, or the agent's setup then fails in it (`reject`), it is
 *   deleted and the agent gets a fresh worktree.
 * - Made ready ahead of time (`prepare`, pre-warming; worktree-prewarm.ts decides when): a new worktree on the default
 *   branch with the project's setup run in it, or one in the pool whose dependencies main no longer has, put on main's
 *   tip and set up again. It is marked `preparing` before git makes or touches the folder and until its setup passed,
 *   so it is never handed out half made; a stopped one is gone on with later, and one a quit left is deleted at start.
 * - Never reviewers, artifact agents, agents in the project folder, throwaway agents, or oIDE's check worktrees
 *   (those are not made through the agents' `WorktreeProvider` at all, and lie outside oIDE's agent worktree folders).
 * - The list is local state (`ui_state`), so it outlives a restart. `trim` deletes what is over the limit: the setting
 *   went down, the project is no longer trusted or open, or the worktree location changed.
 *
 * The folder belongs to one owner at a time: the agent that left it forgets its path (`'recycled'`, ports.ts).
 */
export const PooledWorktree = z.object({
  projectId: Id,
  /** For git, also once the project is gone from oIDE. */
  projectPath: z.string().min(1),
  path: z.string().min(1),
  /** When it became ready: the oldest is taken first. */
  at: z.number(),
  /** What its dependencies were last installed for (`setupKeyAt`, or `UNKNOWN_SETUP_KEY`); absent when nothing ran. */
  setupKey: z.string().optional(),
  /** The agent branch to delete with it: an agent took it and its setup failed there (`reject`). */
  branch: z.string().optional(),
  /** Being deleted: a quit in the middle of it is finished at the next start, never used half deleted. */
  leaving: z.literal(true).optional(),
  /** Being made ready (`prepare`), or stopped in the middle of it: not ready. */
  preparing: z.literal(true).optional(),
  /** oIDE made it ahead of time; no agent worked in it. */
  prewarmed: z.literal(true).optional(),
});
export type PooledWorktree = z.infer<typeof PooledWorktree>;

/** How an agent's setup ended. `running` outlives a quit in the middle of it: the folder may be half installed. */
const SetupNote = z.object({ state: z.enum(['running', 'failed', 'done', 'throwaway']), key: z.string().optional() });

/**
 * The setup key of a worktree whose dependencies nobody can tell: never the key of a commit, so it is refreshed, or
 * deleted when main needs nothing (`dropInstalled`).
 */
export const UNKNOWN_SETUP_KEY = 'unknown';

const POOL_KEY = 'worktreePool';
const setupKeyOf = (agentId: string): string => `worktreeSetup:${agentId}`;

export type PoolEvent = 'kept' | 'keep_failed' | 'reused' | 'reuse_failed' | 'prepared' | 'refreshed' | 'prepare_failed' | 'prepare_stopped';

/** Why a preparation is stopped: `busy` and `quit` leave it for later, `gone` deletes it (no longer wanted). */
export type PrepareStop = 'busy' | 'quit' | 'gone';

/** What `prepare` does next: make a worktree, bring one to main's dependencies, or go on with a stopped one. */
export type PrepareJob = { kind: 'create' } | { kind: 'refresh' | 'continue'; entry: PooledWorktree };

export interface WorktreePoolOptions {
  kv: { get(key: string): unknown; set(key: string, value: unknown): void; delete(key: string): unknown };
  worktrees: Pick<WorktreeManager, 'recycle' | 'adopt' | 'list' | 'root' | 'prepare' | 'refresh'>;
  settings(): Settings;
  project(id: string): { path: string; trusted: boolean } | undefined;
  /** Run `fn` after the agent's pushes and merges (`GitService.afterPushes`). */
  afterPushes<T>(agentId: string, fn: () => Promise<T>): Promise<T>;
  /** Delete a worktree folder (the folder-delete helper, ADR 0045; a held one is retried in the background). */
  drop(projectPath: string, path: string, deleteBranch: boolean): Promise<void>;
  /** Run the project's setup in a worktree no agent is in, as an agent's setup runs; `key`: what it installed for. */
  setup(projectId: string, path: string, signal: AbortSignal): Promise<{ ok: boolean; key?: string }>;
  /** What main's tip needs installed (`setupKeyAt`): undefined is nothing. Rejects when it could not be read. */
  mainNeeds(projectId: string): Promise<string | undefined>;
  /** `prewarmed` with `reused` and `reuse_failed`. */
  track?(event: PoolEvent, prewarmed?: boolean): void;
  /** How many worktrees of a project are ready, or whether one is being prepared, changed. */
  onChange?(status: ReadyWorktrees): void;
  log?: { debug(...a: unknown[]): void; warn(...a: unknown[]): void };
  now?: () => number;
}

/** A builder: the only kind of agent whose worktree goes into or comes out of the pool. */
export function isBuilder(spec: Pick<AgentSpec, 'workIn' | 'reviewOf' | 'artifactId' | 'boardPlan' | 'boardTriage'>): boolean {
  return (spec.workIn === 'worktree-from-main' || spec.workIn === 'worktree-from-current') && spec.reviewOf === undefined && spec.artifactId === undefined && !spec.boardPlan && !spec.boardTriage;
}

export class WorktreePool {
  private entries: PooledWorktree[];
  /** `restore` ran: before it the projects are not known, and `trim` would delete everything. */
  private restored = false;
  /** Quitting: the store closes. */
  private closed = false;
  /** Folders being emptied, taken or deleted now, by path key: oIDE's own, not leftovers, and not to be taken. */
  private readonly busy = new Map<string, { projectId: string; path: string; filling: boolean }>();
  /** Path keys of the folders being deleted, and the deletes. */
  private readonly leaving = new Set<string>();
  private readonly deleting = new Set<Promise<void>>();
  /** Projects a worktree is being prepared for now. */
  private readonly preparing = new Set<string>();
  /** The last status `onChange` was told, per project. */
  private readonly told = new Map<string, string>();

  constructor(private readonly o: WorktreePoolOptions) {
    const saved = z.array(z.unknown()).safeParse(o.kv.get(POOL_KEY));
    this.entries = (saved.success ? saved.data : []).flatMap((e) => {
      const p = PooledWorktree.safeParse(e);
      return p.success ? [p.data] : [];
    });
  }

  /** At start: entries whose folder is gone are dropped, then what is over the limit is deleted. */
  restore(): void {
    this.restored = true;
    this.forget(this.entries.filter((e) => !existsSync(e.path)));
    // A delete or a preparation the last run did not end: half a worktree is never used.
    for (const e of this.entries.filter((x) => x.leaving || x.preparing)) this.delete(e);
    this.trim();
  }

  /** The folders the pool holds for a project (also ones being emptied or deleted): never leftovers. */
  paths(projectId: string): string[] {
    const held = [...this.busy.values()].filter((b) => b.projectId === projectId).map((b) => b.path);
    return [...this.entries.filter((e) => e.projectId === projectId && !held.some((h) => samePath(h, e.path))).map((e) => e.path), ...held];
  }

  /** The folders ready for the project's next agents, oldest first. */
  ready(projectId: string): PooledWorktree[] {
    return this.entries.filter((e) => e.projectId === projectId && !e.leaving && !e.preparing && !this.busy.has(pathKey(e.path)));
  }

  status(projectId: string): ReadyWorktrees {
    return { projectId, ready: this.ready(projectId).length, preparing: this.preparing.has(projectId) };
  }

  has(path: string): boolean {
    return this.busy.has(pathKey(path)) || this.entries.some((e) => samePath(e.path, path));
  }

  /* ------------------------------------------------------------- setup notes */

  noteSetup(agentId: string, state: 'running' | 'failed' | 'done', key?: string): void {
    if (this.isThrowaway(agentId)) return;
    this.o.kv.set(setupKeyOf(agentId), { state, ...(key ? { key } : {}) });
  }

  /** An agent whose worktree is thrown away when it ends (an artifact's retrieval): never in or out of the pool. */
  markThrowaway(agentId: string): void {
    this.o.kv.set(setupKeyOf(agentId), { state: 'throwaway' });
  }

  isThrowaway(agentId: string): boolean {
    const note = SetupNote.safeParse(this.o.kv.get(setupKeyOf(agentId)));
    return note.success && note.data.state === 'throwaway';
  }

  forgetAgent(agentId: string): void {
    this.o.kv.delete(setupKeyOf(agentId));
  }

  /* ---------------------------------------------------------------- in, out */

  /**
   * Keep a finished builder's worktree. False: it was not kept, and the caller deletes it as before. `discarded`: the
   * person threw the work away, so it is kept only with nothing uncommitted in it (a merged one has nothing to lose).
   */
  async put(a: { agentId: string; projectId: string; path: string; branch?: string; discarded: boolean }): Promise<boolean> {
    const p = this.o.project(a.projectId);
    const key = pathKey(a.path);
    if (!p || samePath(a.path, p.path) || this.has(a.path) || !this.hasRoom(a.projectId) || !this.inRoot(a.projectId, p.path, a.path) || !existsSync(a.path)) return false;
    const note = SetupNote.safeParse(this.o.kv.get(setupKeyOf(a.agentId)));
    if (note.success && note.data.state !== 'done') return false;
    const setupKey = note.success ? note.data.key : UNKNOWN_SETUP_KEY;
    this.busy.set(key, { projectId: a.projectId, path: a.path, filling: true });
    try {
      const kept = await this.o.afterPushes(a.agentId, async () => {
        if (a.discarded && (await uncommittedCount(a.path)) > 0) return false;
        await this.o.worktrees.recycle(p.path, a.path, a.branch ? { branch: a.branch } : {});
        return true;
      });
      // The setting, or the project, may have changed meanwhile.
      if (!kept || this.o.project(a.projectId)?.path !== p.path || this.ready(a.projectId).length >= this.limit(a.projectId)) return false;
      this.entries.push({ projectId: a.projectId, projectPath: p.path, path: a.path, at: this.now(), ...(setupKey ? { setupKey } : {}) });
      this.save();
      this.forgetAgent(a.agentId);
      this.o.track?.('kept');
      this.o.log?.debug('worktree kept ready for the next agent', { project: a.projectId, ready: this.ready(a.projectId).length + 1 });
      return true;
    } catch (err) {
      this.o.track?.('keep_failed');
      this.o.log?.debug('worktree not kept; deleting it', { project: a.projectId, error: message(err) });
      return false;
    } finally {
      this.busy.delete(key);
      // It may have filled the pool: one stopped half way has no place any more.
      this.trim();
      this.changed(a.projectId);
    }
  }

  /**
   * The project's oldest ready worktree with the new agent's branch in it, or undefined: the caller makes a fresh one.
   * One that git refuses is deleted. `prewarmed`: oIDE prepared it ahead (pre-warming), no agent worked in it before.
   */
  async take(opts: CreateWorktreeOptions): Promise<(CreatedWorktree & { prewarmed: boolean }) | undefined> {
    if (this.limit(opts.projectId) === 0) return undefined;
    // Main may have dropped its lockfile since the pre-warmer looked: no setup would take the old dependencies out.
    if (this.ready(opts.projectId).some((x) => x.setupKey)) {
      const unread = Symbol('unread');
      const needs = await this.o.mainNeeds(opts.projectId).catch(() => unread);
      if (needs === undefined) this.dropInstalled(opts.projectId);
    }
    this.forget(this.ready(opts.projectId).filter((e) => !existsSync(e.path)));
    const e = this.ready(opts.projectId).find((x) => this.inRoot(opts.projectId, opts.projectPath, x.path) && samePath(x.projectPath, opts.projectPath));
    if (!e) return undefined;
    const key = pathKey(e.path);
    this.busy.set(key, { projectId: e.projectId, path: e.path, filling: false });
    // Off the list first: a quit from here on must not offer an agent's folder to another one.
    this.forget([e]);
    try {
      const wt = await this.o.worktrees.adopt({ ...opts, path: e.path });
      this.o.track?.('reused', !!e.prewarmed);
      this.o.log?.debug('agent starts in a ready worktree', { project: e.projectId, setupKey: e.setupKey ? 'known' : 'none' });
      return { ...wt, prewarmed: !!e.prewarmed };
    } catch (err) {
      this.o.track?.('reuse_failed', !!e.prewarmed);
      this.o.log?.warn('a ready worktree could not be used; making a fresh one', { project: e.projectId, error: message(err) });
      // Someone checked a branch out there: theirs now. It shows under Agent branches and worktrees.
      if (!(err instanceof WorktreeInUseError)) this.delete(e);
      return undefined;
    } finally {
      if (!this.leaving.has(key)) this.busy.delete(key);
      this.changed(e.projectId);
    }
  }

  /**
   * An agent's setup failed in the worktree it took: the folder goes, with the branch made in it, in the background.
   * Whatever is wrong in it (a held file, a broken `node_modules`) must not meet another agent.
   */
  reject(a: { projectId: string; projectPath: string; path: string; branch?: string }): void {
    const e: PooledWorktree = { projectId: a.projectId, projectPath: a.projectPath, path: a.path, at: this.now(), ...(a.branch ? { branch: a.branch } : {}) };
    this.entries.push(e);
    this.o.track?.('reuse_failed');
    this.o.log?.warn('the setup failed in a reused worktree; the agent gets a fresh one', { project: a.projectId });
    this.delete(e);
  }

  /* ------------------------------------------------------------ pre-warming */

  /** Whether the project could hold one more ready worktree: what is being prepared is still wanted. */
  wants(projectId: string): boolean {
    return this.ready(projectId).length < this.limit(projectId);
  }

  /** The project has worktrees in the pool that main may have left behind (`prepare`). */
  holds(projectId: string): boolean {
    return this.entries.some((e) => e.projectId === projectId && !e.leaving);
  }

  /**
   * Main needs nothing installed any more (its lockfile is gone, or the install was turned off): delete what has
   * dependencies in it. Emptying keeps ignored files, and no setup runs that would take them out.
   */
  dropInstalled(projectId: string): void {
    const gone = [...this.ready(projectId).filter((e) => e.setupKey), ...this.halves(projectId)];
    for (const e of gone) this.delete(e);
    if (gone.length) this.o.log?.debug('main needs nothing installed; deleting the ready worktrees that have dependencies', { project: projectId, worktrees: gone.length });
    this.changed(projectId);
  }

  /**
   * What to prepare next, or undefined. `want`: how many ready worktrees the project could use now; `key`: what main's
   * tip needs installed. First one stopped half way (it is of no use as it is), then one whose dependencies are not
   * main's, then a new one.
   */
  nextJob(projectId: string, want: number, key: string): PrepareJob | undefined {
    const limit = this.limit(projectId);
    if (limit === 0) return undefined;
    const ready = this.ready(projectId);
    const half = this.halves(projectId)[0];
    if (half && ready.length < limit) return { kind: 'continue', entry: half };
    const stale = ready.find((e) => e.setupKey !== key);
    if (stale) return { kind: 'refresh', entry: stale };
    return ready.length < Math.min(want, limit) ? { kind: 'create' } : undefined;
  }

  /**
   * Do `nextJob`, one at a time per project (the caller's care). `ready`: the worktree is in the pool. `stopped`:
   * `signal` ended it (its reason is a `PrepareStop`). `failed`: git or the setup failed, and the folder is deleted.
   * `none`: nothing to do, or nothing to do it for by the time it was done. Never throws.
   */
  async prepare(a: { projectId: string; want: number; key: string; signal: AbortSignal }): Promise<'ready' | 'stopped' | 'failed' | 'none'> {
    const { projectId, signal } = a;
    const p = this.o.project(projectId);
    const job = p && !signal.aborted ? this.nextJob(projectId, a.want, a.key) : undefined;
    if (!p || !job) return 'none';
    let e = job.kind === 'create' ? undefined : job.entry;
    // A worktree being refreshed keeps its place; a new one gives way to a finished agent's (`put`).
    const own = (x: PooledWorktree) => this.busy.set(pathKey(x.path), { projectId, path: x.path, filling: job.kind === 'refresh' });
    this.preparing.add(projectId);
    try {
      if (e) {
        own(e);
        e.preparing = true;
        this.save();
        this.changed(projectId);
        await this.o.worktrees.refresh(p.path, e.path);
      } else {
        this.changed(projectId);
        await this.o.worktrees.prepare({ projectPath: p.path, projectId, location: this.o.settings().agents.worktreeLocation }, (path) => {
          // On the list before the folder exists: a quit from here on leaves one the next start deletes.
          e = { projectId, projectPath: p.path, path, at: this.now(), preparing: true, prewarmed: true };
          this.entries.push(e);
          own(e);
          this.save();
        });
      }
      const wt = e!;
      const r = signal.aborted ? { ok: false } : await this.o.setup(projectId, wt.path, signal);
      if (signal.aborted) return this.stopped(wt, signal);
      if (!r.ok) throw new Error('the setup failed');
      // The limit, the project or the worktree location may have changed meanwhile, or main needs nothing any more (no
      // setup ran, and what was installed for an earlier main is still there).
      if (!r.key || !this.wants(projectId) || !this.fits(wt)) {
        this.delete(wt);
        return 'none';
      }
      delete wt.preparing;
      wt.setupKey = r.key;
      wt.at = this.now();
      this.save();
      this.o.track?.(wt.prewarmed && job.kind !== 'refresh' ? 'prepared' : 'refreshed');
      this.o.log?.debug('worktree prepared for the next agent', { project: projectId, how: job.kind });
      return 'ready';
    } catch (err) {
      const wt = e as PooledWorktree | undefined;
      if (signal.aborted) return this.stopped(wt, signal);
      this.o.track?.('prepare_failed');
      this.o.log?.warn('a worktree could not be prepared', { project: projectId, how: job.kind, error: message(err) });
      // Someone checked a branch out there: theirs now.
      if (wt && err instanceof WorktreeInUseError) this.forget([wt]);
      else if (wt) this.delete(wt);
      return 'failed';
    } finally {
      const wt = e as PooledWorktree | undefined;
      if (wt && !this.leaving.has(pathKey(wt.path))) this.busy.delete(pathKey(wt.path));
      this.preparing.delete(projectId);
      this.changed(projectId);
    }
  }

  private stopped(wt: PooledWorktree | undefined, signal: AbortSignal): 'stopped' {
    if (signal.reason !== 'quit') this.o.track?.('prepare_stopped');
    // Stopped for a busy machine or a quit, it stays on the list as half made (`nextJob`, `restore`),
    // unless the pool filled up meanwhile.
    if (wt && signal.reason !== 'quit' && (signal.reason === 'gone' || !this.wants(wt.projectId))) this.delete(wt);
    return 'stopped';
  }

  /** Worktrees whose preparation was stopped. */
  private halves(projectId: string): PooledWorktree[] {
    return this.entries.filter((e) => e.projectId === projectId && e.preparing && !e.leaving && !this.busy.has(pathKey(e.path)));
  }

  /** Tell `onChange` when the project's status is no longer what it was told. */
  private changed(projectId: string): void {
    const s = this.status(projectId);
    const key = `${s.ready} ${s.preparing}`;
    if ((this.told.get(projectId) ?? '0 false') === key) return;
    this.told.set(projectId, key);
    this.o.onChange?.(s);
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  /* ----------------------------------------------------------------- limits */

  /** Delete what is over a project's limit, the oldest first (the newest have the newest dependencies). */
  trim(): void {
    if (!this.restored) return;
    for (const projectId of new Set(this.entries.map((e) => e.projectId))) {
      const limit = this.limit(projectId);
      const ready = this.ready(projectId);
      const keep = new Set(limit > 0 ? ready.filter((e) => this.fits(e)).slice(-limit) : []);
      for (const e of ready) if (!keep.has(e)) this.delete(e);
      for (const e of this.halves(projectId)) if (keep.size >= limit || !this.fits(e)) this.delete(e);
      this.changed(projectId);
    }
  }

  /** It belongs to the project as it is open now, in the folder its new worktrees go to. */
  private fits(e: PooledWorktree): boolean {
    const p = this.o.project(e.projectId);
    return !!p && samePath(e.projectPath, p.path) && this.inRoot(e.projectId, p.path, e.path);
  }

  /** The project leaves oIDE: all of its ready worktrees go. Resolves once their folders are gone. */
  async removeProject(projectId: string): Promise<void> {
    for (const e of [...this.ready(projectId), ...this.halves(projectId)]) this.delete(e);
    await this.idle();
    this.told.delete(projectId);
  }

  /** Quit: nothing is stored any more. A delete that is still running is on the list as `leaving`: the next start ends it. */
  close(): void {
    this.closed = true;
  }

  /** Resolves when the deletes started so far have ended (project removal, quit, tests). */
  async idle(): Promise<void> {
    while (this.deleting.size) await Promise.allSettled([...this.deleting]);
  }

  private delete(e: PooledWorktree): void {
    const key = pathKey(e.path);
    this.leaving.add(key);
    this.busy.set(key, { projectId: e.projectId, path: e.path, filling: false });
    if (this.entries.includes(e)) {
      e.leaving = true;
      this.save();
    }
    const run = (async () => {
      const entry = existsSync(e.projectPath) ? (await this.o.worktrees.list(e.projectPath).catch(() => [])).find((w) => samePath(w.path, e.path)) : undefined;
      if (entry?.branch && entry.branch !== e.branch) return this.o.log?.warn('a ready worktree has a branch checked out; left alone', { project: e.projectId });
      if (existsSync(e.path)) await this.o.drop(e.projectPath, e.path, !!e.branch);
    })()
      .catch((err: unknown) => this.o.log?.warn('a ready worktree could not be deleted', { project: e.projectId, error: message(err) }))
      .finally(() => {
        this.forget([e]);
        this.leaving.delete(key);
        this.busy.delete(key);
        this.deleting.delete(run);
        this.changed(e.projectId);
      });
    this.deleting.add(run);
  }

  private limit(projectId: string): number {
    return this.o.project(projectId)?.trusted ? worktreePoolOf(this.o.settings(), projectId) : 0;
  }

  private hasRoom(projectId: string): boolean {
    const filling = [...this.busy.values()].filter((b) => b.filling && b.projectId === projectId).length;
    return this.ready(projectId).length + filling < this.limit(projectId);
  }

  /** Inside the folder new worktrees of the project go to now (Settings › Agents › Worktree location). */
  private inRoot(projectId: string, projectPath: string, path: string): boolean {
    const root = this.o.worktrees.root(projectId, projectPath, this.o.settings().agents.worktreeLocation);
    return isInside(root, path) && !samePath(root, path);
  }

  private forget(gone: readonly PooledWorktree[]): void {
    if (!gone.length) return;
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => !gone.some((g) => samePath(g.path, e.path)));
    if (this.entries.length !== before) this.save();
  }

  private save(): void {
    if (this.closed) return;
    if (this.entries.length) this.o.kv.set(POOL_KEY, this.entries);
    else this.o.kv.delete(POOL_KEY);
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message.slice(0, 200) : 'error';
}
