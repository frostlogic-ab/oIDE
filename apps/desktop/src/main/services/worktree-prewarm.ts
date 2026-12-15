import type { AutopilotBoardStatus, AutopilotStatus } from '@oide/protocol';
import { CPU_THRESHOLD, MACHINE_POLL_MS } from './check-run.js';
import type { PrepareStop, WorktreePool } from './worktree-pool.js';

/**
 * Pre-warming (wiki git-worktrees.md › Pre-warming): when the pool (worktree-pool.ts) prepares a worktree ahead of time,
 * so an agent Autopilot starts finds its dependencies installed.
 *
 * - **A new one** while a trusted project has fewer ready worktrees than the least of: the cards Autopilot will start
 *   next (`wanted`), and Settings › Projects › Keep up to N ready worktrees. Those cards are the eligible ones
 *   (`AutopilotService.status()`, over its boards with Autopilot on; none while Autopilot is paused): all of them on a
 *   board that holds on nothing, on `no_slot` or on `gate_reserve` (a slot kept free for work being verified, counted like
 *   `no_slot`), as they start the moment a slot frees, whether or not one is free now; on a board held by anything else,
 *   only as many as there are free Max running slots.
 * - **A refresh** of one whose dependencies are not those of main's tip (`setupKey`), whatever the cards say.
 * - One at a time per project, each started only while the CPU is under the checks' threshold. The machine getting busy,
 *   the project leaving oIDE or its trust, and the pool turned off stop it at once (`recheck`, and a look at the CPU
 *   every `MACHINE_POLL_MS`). A setup can be what makes the machine busy, so a stopped one is gone on with later, after
 *   a wait that doubles each time; the same wait follows a failure, unless main's dependencies change first.
 * - Main needs nothing installed (no `.oide/setup`, no lockfile): nothing is prepared, and ready ones with dependencies
 *   of an earlier main are deleted at once. When git could not say, nothing happens until the next look.
 */
export interface PrewarmOptions {
  pool: Pick<WorktreePool, 'prepare' | 'nextJob' | 'wants' | 'holds' | 'dropInstalled'>;
  projects(): ReadonlyArray<{ id: string; path: string; trusted: boolean }>;
  autopilot(): Promise<Pick<AutopilotStatus, 'paused' | 'boards'>>;
  /** Max running, less the agents that hold or wait for a slot. */
  freeSlots(): number;
  /** What main's tip needs installed (`setupKeyAt`): undefined is nothing. Rejects when it could not be read. */
  setupKey(project: { id: string; path: string }): Promise<string | undefined>;
  cpuLoad(): number | undefined;
  log?: { debug(...a: unknown[]): void; warn(...a: unknown[]): void };
  /** Tests. */
  now?: () => number;
  pokeMs?: number;
  pollMs?: number;
}

/** Looked at this often without an event. */
export const PREWARM_TICK_MS = 60_000;
const POKE_MS = 1_000;
/** The wait after a stop or a failure: doubled each time, up to the longest. */
export const PREWARM_WAIT_MS = 60_000;
export const PREWARM_MAX_WAIT_MS = 30 * 60_000;

export class WorktreePrewarmer {
  private readonly running = new Map<string, { ctrl: AbortController; done: Promise<void> }>();
  /** Stops and failures in a row, per project, and the setup key they were for. */
  private readonly held = new Map<string, { key: string; tries: number; until: number }>();
  /** Being removed from oIDE: still on the project list until that is done. */
  private readonly leaving = new Set<string>();
  private tick: NodeJS.Timeout | undefined;
  private timer: NodeJS.Timeout | undefined;
  private quietTimer: NodeJS.Timeout | undefined;
  private looking = false;
  private again = false;
  private started = false;
  private disposed = false;

  constructor(private readonly o: PrewarmOptions) {}

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    this.tick = setInterval(() => this.poke(), PREWARM_TICK_MS);
    this.tick.unref?.();
    this.poke();
  }

  /** Something changed (a card, a slot, the pool, main, a setting): stop what is no longer wanted, and look soon. */
  poke(): void {
    this.recheck();
    if (!this.started || this.disposed || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.look();
    }, this.o.pokeMs ?? POKE_MS);
    this.timer.unref?.();
  }

  /** Stop, at once, the preparations whose project or place in the pool is gone. */
  recheck(): void {
    if (!this.running.size) return;
    const open = new Map(this.o.projects().map((p) => [p.id, p.trusted]));
    for (const [id, r] of this.running) if (!open.get(id) || !this.o.pool.wants(id)) stop(r.ctrl, 'gone');
  }

  /** The project leaves oIDE: resolves when nothing is prepared for it any more. */
  async stopProject(projectId: string): Promise<void> {
    this.leaving.add(projectId);
    const r = this.running.get(projectId);
    this.held.delete(projectId);
    if (!r) return;
    stop(r.ctrl, 'gone');
    await r.done;
  }

  /** Quit: stop the setups. What they were preparing is deleted at the next start (`WorktreePool.restore`). */
  async dispose(): Promise<void> {
    this.disposed = true;
    clearInterval(this.tick);
    clearTimeout(this.timer);
    clearTimeout(this.quietTimer);
    for (const r of this.running.values()) stop(r.ctrl, 'quit');
    await Promise.race([Promise.all([...this.running.values()].map((r) => r.done)), new Promise((r) => setTimeout(r, 15_000).unref?.())]);
  }

  /** Start what is to be prepared now. */
  private async look(): Promise<void> {
    if (this.disposed) return;
    if (this.looking) {
      this.again = true;
      return;
    }
    this.looking = true;
    try {
      do {
        this.again = false;
        await this.lookOnce();
      } while (this.again && !this.disposed);
    } catch (err) {
      this.o.log?.warn('pre-warming could not look for work', { error: err instanceof Error ? err.message.slice(0, 200) : 'error' });
    } finally {
      this.looking = false;
    }
  }

  private async lookOnce(): Promise<void> {
    const listed = this.o.projects();
    for (const id of this.leaving) if (!listed.some((p) => p.id === id)) this.leaving.delete(id);
    const projects = listed.filter((p) => p.trusted && !this.running.has(p.id) && !this.leaving.has(p.id));
    if (!projects.length) return;
    const autopilot = await this.o.autopilot();
    for (const p of projects) {
      const want = autopilot.paused ? 0 : wanted(autopilot.boards, p.id, this.o.freeSlots());
      if (!(want > 0 && this.o.pool.wants(p.id)) && !this.o.pool.holds(p.id)) continue;
      let key: string | undefined;
      try {
        key = await this.o.setupKey(p);
      } catch (err) {
        this.o.log?.debug('what main needs installed could not be read', { project: p.id, error: err instanceof Error ? err.message.slice(0, 200) : 'error' });
        continue;
      }
      if (this.disposed) return;
      if (!key) {
        this.o.pool.dropInstalled(p.id);
        continue;
      }
      if (!this.o.pool.nextJob(p.id, want, key)) continue;
      const held = this.held.get(p.id);
      if (held && held.key !== key) this.held.delete(p.id);
      else if (held && this.now() < held.until) continue;
      if (!this.quiet()) {
        this.waitForQuiet();
        continue;
      }
      // Looked up before the awaits above: the project may have left, or lost its trust, since.
      if (!this.running.has(p.id) && !this.leaving.has(p.id) && this.o.projects().some((x) => x.id === p.id && x.trusted)) this.prepare(p.id, want, key);
    }
  }

  private prepare(projectId: string, want: number, key: string): void {
    const ctrl = new AbortController();
    const watch = setInterval(() => {
      this.recheck();
      const cpu = this.cpu();
      if (cpu !== undefined && cpu >= CPU_THRESHOLD) stop(ctrl, 'busy');
    }, this.o.pollMs ?? MACHINE_POLL_MS);
    watch.unref?.();
    const done = this.o.pool.prepare({ projectId, want, key, signal: ctrl.signal }).then((outcome) => {
      clearInterval(watch);
      this.running.delete(projectId);
      if (outcome === 'ready') this.held.delete(projectId);
      else if (outcome === 'failed' || (outcome === 'stopped' && ctrl.signal.reason === 'busy')) {
        const tries = (this.held.get(projectId)?.tries ?? 0) + 1;
        this.held.set(projectId, { key, tries, until: this.now() + Math.min(PREWARM_MAX_WAIT_MS, PREWARM_WAIT_MS * 2 ** (tries - 1)) });
        this.o.log?.debug('pre-warming waits', { project: projectId, after: outcome, tries });
      }
      // The next one, if one is still wanted.
      this.poke();
    });
    this.running.set(projectId, { ctrl, done });
  }

  /** While work waits for the CPU, only the CPU is looked at. */
  private waitForQuiet(): void {
    if (this.quietTimer || this.disposed) return;
    this.quietTimer = setTimeout(() => {
      this.quietTimer = undefined;
      if (this.quiet()) void this.look();
      else this.waitForQuiet();
    }, this.o.pollMs ?? MACHINE_POLL_MS);
    this.quietTimer.unref?.();
  }

  /** Under the checks' threshold; not known yet counts as busy. */
  private quiet(): boolean {
    const cpu = this.cpu();
    return cpu !== undefined && cpu < CPU_THRESHOLD;
  }

  private cpu(): number | undefined {
    try {
      return this.o.cpuLoad();
    } catch {
      return undefined;
    }
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }
}

/**
 * How many of a project's cards Autopilot will start next: every eligible card of a board that holds on nothing, on
 * `no_slot` or on `gate_reserve` (it starts as soon as a slot frees, so a slot taken or kept now is no reason to wait), and on boards held by
 * anything else, as many as there are free slots. A board held by `paused` counts for nothing.
 */
export function wanted(boards: ReadonlyArray<Pick<AutopilotBoardStatus, 'projectId' | 'enabled' | 'eligible' | 'holding'>>, projectId: string, freeSlots: number): number {
  let next = 0;
  let held = 0;
  for (const b of boards) {
    if (!b.enabled || b.projectId !== projectId || b.holding === 'paused') continue;
    if (!b.holding || b.holding === 'no_slot' || b.holding === 'gate_reserve') next += b.eligible;
    else held += b.eligible;
  }
  return next + Math.min(held, Math.max(0, freeSlots));
}

function stop(ctrl: AbortController, why: PrepareStop): void {
  if (!ctrl.signal.aborted) ctrl.abort(why);
}
