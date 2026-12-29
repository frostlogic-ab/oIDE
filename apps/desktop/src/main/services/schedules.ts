import { z } from 'zod';
import {
  describeRule,
  nextRunAfter,
  providerOf,
  SCHEDULE_GRACE_MS,
  SCHEDULE_LATE_MS,
  ScheduleSaveInput,
  SCHEDULES_MAX,
  scheduleLabel,
  type AgentProvider,
  type AgentSpecInput,
  type AgentSummary,
  type GovernorHold,
  type PermissionMode,
  type Schedule,
  type ScheduleRun,
  type ScheduleView,
  type TelemetryEventName,
  type TelemetryEventProps,
} from '@oide/protocol';
import { confirmOwed } from '../security/confirm.js';
import { accountKeyOf, type GovernorVerdict } from './governor.js';

/**
 * Schedules (ADR 0039, Schedules): a saved Spawn plus a time rule. While oIDE is open, main starts an
 * ordinary agent from the saved spec at the rule's times.
 *
 * - One timer, for the soonest due schedule (re-armed at least every minute, so a sleep or a clock
 *   change is noticed even without an OS event). Recomputed after every run and every change.
 * - Missed runs are skipped, never caught up: a due time that passed while oIDE was closed, the
 *   computer asleep or the clock jumped is recorded as "Missed" and the schedule waits for its next time.
 * - One live run per schedule: while the previous run's agent is on the Wall (working, or waiting for
 *   the person), a due run is skipped with that reason.
 * - The governor (governor.ts, shared with Autopilot): a free slot and nobody queued on the account,
 *   not rate-limited, under the usage ceiling. A run it holds for 30 minutes is skipped. No retries.
 * - A due run spends its time before the agent starts (next time written first), so a crash or a
 *   restart can never start it twice.
 * - Trusted projects only, never Bypass: refused when saved and again when run.
 */

export interface SchedulesRepoLike {
  list(): Schedule[];
  get(id: string): Schedule | undefined;
  put(s: Omit<Schedule, 'id'> & { id?: string }): Schedule;
  remove(id: string): boolean;
  count(): number;
}

export interface ScheduleKv {
  get<T>(key: string, schema?: z.ZodType<T>): T | undefined;
  set(key: string, value: unknown, now?: number): void;
}

/** What the first switch-on dialog shows. */
export interface ScheduleConfirmInfo {
  mode: PermissionMode;
  label: string;
  rule: string;
}

export interface ScheduleDeps {
  repo: SchedulesRepoLike;
  kv: ScheduleKv;
  /** An open project: whether it is trusted. */
  project(id: string): { trusted: boolean } | undefined;
  /** Live agents (the Wall). */
  agents(): AgentSummary[];
  /** The governor's account lines (one instance shared with Autopilot). */
  governor: { check(account: string, provider: AgentProvider, now: number): GovernorVerdict };
  spawn(spec: AgentSpecInput): Promise<AgentSummary[]>;
  /** The first schedule switched on: what it means. True when the person agreed. */
  confirmFirst(info: ScheduleConfirmInfo): Promise<boolean>;
  emit(list: ScheduleView[]): void;
  notify?(level: 'info' | 'warning', message: string, agentId?: string): void;
  track?<K extends TelemetryEventName>(name: K, props: TelemetryEventProps<K>): void;
  log?(message: string, detail?: unknown): void;
  /** Wall clock (tests use a fake one). */
  now?(): number;
  /** A monotonic clock, to notice the wall clock jumping (a clock change, a sleep). Default: performance.now. */
  mono?(): number;
  timers?: ScheduleTimers;
}

export interface ScheduleTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(t: unknown): void;
}

const NODE_TIMERS: ScheduleTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms).unref(),
  clearTimeout: (t) => clearTimeout(t as NodeJS.Timeout),
};

export class ScheduleError extends Error {
  constructor(
    message: string,
    readonly code: 'forbidden' | 'invalid_input' | 'not_found' | 'conflict',
  ) {
    super(message);
    this.name = 'ScheduleError';
  }
}

export const SCHEDULES_CONFIRMED_KEY = 'schedules:confirmed';
/** The timer never sleeps longer than this, so a jumped clock is noticed within a minute. */
export const SCHEDULE_TICK_MS = 60_000;
/** A wall clock that moved this much more (or less) than the monotonic one jumped. */
const JUMP_MS = 60_000;
/** Statuses that mean the agent no longer works nor waits for anyone. */
const ENDED = new Set(['done', 'stopped']);

/** `spent`: the time was already written as run (a timed start that reached the spawn). */
type Attempt = { kind: 'run'; run: ScheduleRun; spent?: boolean } | { kind: 'held'; hold: GovernorHold };

export class ScheduleService {
  private readonly timers: ScheduleTimers;
  private timer: unknown;
  private pokeTimer: unknown;
  private disposed = false;
  private started = false;
  /** Due runs the governor holds right now, per schedule (in memory: a restart makes them missed). */
  private readonly pending = new Map<string, { due: number; hold: GovernorHold }>();
  /** oIDE has been open and awake since: a due time before it that nobody saw is missed. */
  private awakeSince = 0;
  private asleep = false;
  private lastWall: number | undefined;
  private lastMono: number | undefined;
  /** Every pass, save and Run now runs in turn (never two starts racing for one schedule). */
  private chain: Promise<unknown> = Promise.resolve();
  private lastEmitted = '';

  constructor(private readonly d: ScheduleDeps) {
    this.timers = d.timers ?? NODE_TIMERS;
  }

  private get now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private mono(): number {
    return this.d.mono?.() ?? performance.now();
  }

  /** Run `fn` after everything queued before it. */
  private serial<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Start keeping time. Every due time before now was missed (oIDE was closed). */
  start(): Promise<void> {
    if (this.started || this.disposed) return Promise.resolve();
    this.started = true;
    this.awakeSince = this.now;
    return this.evaluate();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer);
    if (this.pokeTimer !== undefined) this.timers.clearTimeout(this.pokeTimer);
    this.timer = undefined;
    this.pokeTimer = undefined;
  }

  /** The computer goes to sleep: nothing is due until it wakes. */
  suspend(): void {
    this.asleep = true;
  }

  /** The computer woke: what fell due while it slept is missed; look now. */
  resume(): void {
    this.asleep = false;
    this.awakeSince = this.now;
    void this.evaluate();
  }

  /** Something changed (an agent's status, plan usage): look again soon, coalesced. */
  poke(): void {
    if (this.disposed || !this.started || this.pokeTimer !== undefined) return;
    this.pokeTimer = this.timers.setTimeout(() => {
      this.pokeTimer = undefined;
      void this.evaluate();
    }, 250);
  }

  /** Whether an agent's change can matter: a schedule waits on the governor, or the agent is a scheduled one. */
  watches(a: Pick<AgentSummary, 'schedule'>): boolean {
    return this.pending.size > 0 || a.schedule !== undefined;
  }

  list(): ScheduleView[] {
    return this.d.repo.list().map((s) => this.view(s));
  }

  private view(s: Schedule): ScheduleView {
    const p = this.pending.get(s.id);
    return p && s.enabled ? { ...s, holding: p.hold } : s;
  }

  private publish(): void {
    const list = this.list();
    const key = JSON.stringify(list);
    if (key === this.lastEmitted) return;
    this.lastEmitted = key;
    this.d.emit(list);
  }

  /** Refused unless the project is open and trusted. */
  private requireTrusted(projectId: string): void {
    const p = this.d.project(projectId);
    if (!p) throw new ScheduleError('A schedule needs a project that is open in oIDE.', 'invalid_input');
    if (!p.trusted)
      throw new ScheduleError(
        'Schedules run only in trusted projects. Trust the project first.',
        'forbidden',
      );
  }

  /** The person said yes to the first schedule switched on, on this machine. */
  private get confirmed(): boolean {
    return this.d.kv.get(SCHEDULES_CONFIRMED_KEY, z.boolean()) === true;
  }

  private isTrusted(projectId: string): boolean {
    return this.d.project(projectId)?.trusted === true;
  }

  /** `save` opens its question for this input (the first schedule switched on). */
  saveAsks(raw: z.input<typeof ScheduleSaveInput>): boolean {
    const input = ScheduleSaveInput.safeParse(raw).data;
    if (!input?.enabled || this.confirmed || input.spec.mode === 'bypassPermissions' || !this.isTrusted(input.spec.projectId)) return false;
    const old = input.id ? this.d.repo.get(input.id) : undefined;
    return input.id ? old !== undefined && !old.enabled : this.d.repo.count() < SCHEDULES_MAX;
  }

  /** `setEnabled` opens its question for this schedule. */
  setEnabledAsks(id: string, enabled: boolean): boolean {
    const s = this.d.repo.get(id);
    return !!s && enabled && !s.enabled && !this.confirmed && s.spec.mode !== 'bypassPermissions' && this.isTrusted(s.spec.projectId);
  }

  /** The first schedule switched on, on this machine: the person says yes once. */
  private async confirmOnce(s: Pick<Schedule, 'spec' | 'rule'> & Partial<Schedule>): Promise<void> {
    // Read when its turn comes: another schedule's yes may have come while this one waited, its countdown skipped.
    if (this.confirmed && !confirmOwed()) return;
    const ok = await this.d.confirmFirst({
      mode: s.spec.mode,
      label: scheduleLabel(s.spec.goal),
      rule: describeRule(s.rule),
    });
    if (!ok) throw new ScheduleError('The schedule was not switched on.', 'forbidden');
    this.d.kv.set(SCHEDULES_CONFIRMED_KEY, true, this.now);
  }

  /** Create or update (the user's path only: IPC `schedules.save`). */
  save(raw: z.input<typeof ScheduleSaveInput>): Promise<ScheduleView> {
    const parsed = ScheduleSaveInput.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const bypass = parsed.error.issues.some((i) => i.path.join('.') === 'spec.mode');
      return Promise.reject(
        new ScheduleError(issue?.message ?? 'Not a valid schedule.', bypass ? 'forbidden' : 'invalid_input'),
      );
    }
    const input = parsed.data;
    return this.serial(async () => {
      if (input.spec.mode === 'bypassPermissions')
        throw new ScheduleError('A schedule never runs in Bypass. Pick another mode.', 'forbidden');
      this.requireTrusted(input.spec.projectId);
      const old = input.id ? this.d.repo.get(input.id) : undefined;
      if (input.id && !old) throw new ScheduleError('That schedule no longer exists.', 'not_found');
      if (!old && this.d.repo.count() >= SCHEDULES_MAX)
        throw new ScheduleError(`At most ${SCHEDULES_MAX} schedules. Delete one first.`, 'conflict');
      if (input.enabled && (!old?.enabled || confirmOwed())) await this.confirmOnce(input);
      if (this.disposed) throw new ScheduleError('oIDE is closing.', 'conflict');
      const now = this.now;
      // A new rule, or switched on: its times count from now.
      const restart = !old || !old.enabled || JSON.stringify(old.rule) !== JSON.stringify(input.rule);
      const anchorAt = restart ? now : old.anchorAt;
      const nextRunAt = input.enabled
        ? restart || old.nextRunAt === undefined
          ? nextRunAfter(input.rule, now, anchorAt)
          : old.nextRunAt
        : undefined;
      const saved = this.d.repo.put({
        ...(old ? { id: old.id } : {}),
        spec: input.spec,
        rule: input.rule,
        enabled: input.enabled,
        anchorAt,
        ...(nextRunAt !== undefined ? { nextRunAt } : {}),
        ...(old?.lastRun ? { lastRun: old.lastRun } : {}),
        createdAt: old?.createdAt ?? now,
        updatedAt: now,
      });
      if (restart || !input.enabled) this.pending.delete(saved.id);
      this.d.track?.('schedule_saved', { rule: saved.rule.kind });
      this.arm();
      this.publish();
      return this.view(saved);
    });
  }

  setEnabled(id: string, enabled: boolean): Promise<ScheduleView> {
    return this.serial(async () => {
      const s = this.d.repo.get(id);
      if (!s) throw new ScheduleError('That schedule no longer exists.', 'not_found');
      if (s.enabled === enabled) return this.view(s);
      let saved: Schedule;
      if (!enabled) {
        const { nextRunAt: _drop, ...rest } = s;
        saved = this.d.repo.put({ ...rest, enabled: false, updatedAt: this.now });
        this.pending.delete(id);
      } else {
        if (s.spec.mode === 'bypassPermissions')
          throw new ScheduleError(
            'A schedule never runs in Bypass. Edit it and pick another mode.',
            'forbidden',
          );
        this.requireTrusted(s.spec.projectId);
        await this.confirmOnce(s);
        const now = this.now;
        saved = this.d.repo.put({
          ...s,
          enabled: true,
          anchorAt: now,
          nextRunAt: nextRunAfter(s.rule, now, now),
          updatedAt: now,
        });
      }
      this.arm();
      this.publish();
      return this.view(saved);
    });
  }

  delete(id: string): Promise<void> {
    return this.serial(() => {
      if (!this.d.repo.remove(id)) throw new ScheduleError('That schedule no longer exists.', 'not_found');
      this.pending.delete(id);
      this.arm();
      this.publish();
    });
  }

  /** A removed project took its schedules (the database cascade): tell the UI. */
  refresh(): void {
    for (const id of this.pending.keys()) if (!this.d.repo.get(id)) this.pending.delete(id);
    this.arm();
    this.publish();
  }

  /** Run now: the same checks as a timed run; its next time does not change. */
  runNow(id: string): Promise<{ agentId: string }> {
    return this.serial(async () => {
      const s = this.d.repo.get(id);
      if (!s) throw new ScheduleError('That schedule no longer exists.', 'not_found');
      const now = this.now;
      const r = await this.attempt(s, now, true);
      if (r.kind === 'held')
        throw new ScheduleError(`Not started: ${heldText(r.hold)}. Try again later.`, 'conflict');
      this.record(s.id, r.run);
      this.publish();
      if (r.run.outcome === 'live')
        throw new ScheduleError(
          'Not started: the previous run of this schedule is still on the Agents screen. Finish or archive it first.',
          'conflict',
        );
      if (r.run.outcome !== 'started' || !r.run.agentId)
        throw new ScheduleError(`Not started${r.run.detail ? `: ${r.run.detail}` : ''}.`, 'invalid_input');
      return { agentId: r.run.agentId };
    });
  }

  /** Look at every schedule that is on (serial; a call while one runs queues one more pass). */
  evaluate(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return this.serial(() => this.pass()).catch((err: unknown) =>
      this.d.log?.('schedules: evaluation failed', err),
    );
  }

  /** The wall clock moved unlike the monotonic one: a clock change or a sleep. */
  private noticeJump(now: number): 'forward' | 'back' | undefined {
    const mono = this.mono();
    const prev = { wall: this.lastWall, mono: this.lastMono };
    this.lastWall = now;
    this.lastMono = mono;
    if (prev.wall === undefined || prev.mono === undefined) return undefined;
    const drift = now - prev.wall - (mono - prev.mono);
    if (drift > JUMP_MS) return 'forward';
    if (drift < -JUMP_MS) return 'back';
    return undefined;
  }

  private async pass(): Promise<void> {
    if (this.disposed || !this.started) return;
    const now = this.now;
    // A timer fired after a suspend whose resume never came: the computer is awake. What fell due before now was not seen.
    if (this.asleep) {
      this.asleep = false;
      this.awakeSince = now;
    }
    const jump = this.noticeJump(now);
    // Anything that fell due across a jump was not seen at its time: missed, not caught up.
    if (jump) this.awakeSince = now;
    for (const s of this.d.repo.list()) {
      if (this.disposed) return;
      if (!s.enabled) continue;
      const next = s.nextRunAt;
      // The clock went back: the next time counts from now, never before the last run (no double run).
      if (next === undefined || (jump === 'back' && !this.pending.has(s.id))) {
        const recomputed = nextRunAfter(s.rule, Math.max(now, s.lastRun?.at ?? -Infinity), s.anchorAt);
        if (recomputed !== next) this.d.repo.put({ ...s, nextRunAt: recomputed });
        continue;
      }
      if (now < next) continue;
      const p = this.pending.get(s.id);
      const pending = p?.due === next ? p : undefined;
      if (!pending) this.pending.delete(s.id);
      // Not seen at its time (oIDE closed, asleep, the clock jumped, also while held): missed. The latest time passed is reported.
      if (next < this.awakeSince || (!pending && now - next > SCHEDULE_LATE_MS)) {
        this.pending.delete(s.id);
        let last = next;
        for (
          let i = 0, n = nextRunAfter(s.rule, last, s.anchorAt);
          n <= now && i < 10_000;
          i++, n = nextRunAfter(s.rule, last, s.anchorAt)
        )
          last = n;
        this.advance(s, now, { at: last, outcome: 'missed' });
        continue;
      }
      if (pending && now - next > SCHEDULE_GRACE_MS) {
        // Held by the governor for 30 minutes: skipped, never retried.
        this.pending.delete(s.id);
        this.advance(s, now, { at: next, outcome: 'limits', hold: pending.hold });
        this.d.notify?.(
          'info',
          `The schedule "${scheduleLabel(s.spec.goal, 60)}" was skipped: ${heldText(pending.hold)} for 30 minutes after its time.`,
        );
        continue;
      }
      const r = await this.attempt(s, next, false);
      if (r.kind === 'held') {
        this.pending.set(s.id, { due: next, hold: r.hold });
        continue;
      }
      this.pending.delete(s.id);
      // A start wrote its run and next time before the agent started; a skip is written here.
      if (!r.spent) this.advance(s, now, r.run);
    }
    this.arm();
    this.publish();
  }

  /** Record a run and move to the next time. */
  private advance(s: Schedule, now: number, run: ScheduleRun): void {
    const cur = this.d.repo.get(s.id) ?? s;
    const nextRunAt = cur.enabled ? nextRunAfter(cur.rule, Math.max(now, run.at), cur.anchorAt) : undefined;
    const { nextRunAt: _drop, ...rest } = cur;
    this.d.repo.put({ ...rest, ...(nextRunAt !== undefined ? { nextRunAt } : {}), lastRun: run });
    this.trackRun(run);
  }

  private record(id: string, run: ScheduleRun): void {
    const cur = this.d.repo.get(id);
    if (cur) this.d.repo.put({ ...cur, lastRun: run });
    this.trackRun(run);
  }

  private trackRun(run: ScheduleRun): void {
    const outcome =
      run.outcome === 'started'
        ? 'started'
        : run.outcome === 'missed'
          ? 'skipped_missed'
          : run.outcome === 'live'
            ? 'skipped_live'
            : run.outcome === 'limits'
              ? 'skipped_limits'
              : 'failed';
    this.d.track?.('schedule_run', { outcome, manual: run.manual === true });
  }

  /** The previous run's agent is still on the Wall, working or waiting for the person. */
  private liveRun(id: string): AgentSummary | undefined {
    return this.d.agents().find((a) => a.schedule === id && !a.archived && !ENDED.has(a.status));
  }

  /**
   * One start of `s` for its time `due`: the checks, then the spawn. A timed start writes the next time
   * (and the run) before the agent starts, so nothing can start it twice.
   */
  private async attempt(s: Schedule, due: number, manual: boolean): Promise<Attempt> {
    const base = { at: due, ...(manual ? { manual: true } : {}) };
    const project = this.d.project(s.spec.projectId);
    if (!project)
      return { kind: 'run', run: { ...base, outcome: 'failed', detail: 'the project is not open in oIDE' } };
    if (!project.trusted)
      return { kind: 'run', run: { ...base, outcome: 'failed', detail: 'the project is not trusted' } };
    if (s.spec.mode === 'bypassPermissions')
      return { kind: 'run', run: { ...base, outcome: 'failed', detail: 'a schedule never runs in Bypass' } };
    const live = this.liveRun(s.id);
    // The live agent's id, so the list links to what holds the schedule back.
    if (live) return { kind: 'run', run: { ...base, outcome: 'live', agentId: live.id } };
    const provider = providerOf(s.spec);
    const verdict = this.d.governor.check(accountKeyOf(s.spec), provider, this.now);
    if (verdict.hold) return { kind: 'held', hold: verdict.hold };
    if (this.disposed) return { kind: 'held', hold: 'no_slot' };
    const now = this.now;
    if (!manual) {
      // Spend the time first: a crash or a quit from here on never starts this time again.
      const cur = this.d.repo.get(s.id);
      if (!cur?.enabled || cur.nextRunAt !== due) return { kind: 'held', hold: 'no_slot' };
      this.d.repo.put({
        ...cur,
        nextRunAt: nextRunAfter(cur.rule, Math.max(now, due), cur.anchorAt),
        lastRun: { ...base, outcome: 'started' },
      });
    }
    let agent: AgentSummary | undefined;
    let run: ScheduleRun;
    try {
      [agent] = await this.d.spawn({ ...s.spec, workIn: 'worktree-from-main', attempts: 1, schedule: s.id });
      run = agent
        ? { ...base, outcome: 'started', agentId: agent.id }
        : { ...base, outcome: 'failed', detail: 'no agent was started' };
    } catch (err) {
      this.d.log?.('schedules: the agent could not be started', err);
      run = { ...base, outcome: 'failed', detail: String((err as Error)?.message ?? err).slice(0, 400) };
    }
    // Run now: recorded (and counted) by `runNow`.
    if (!manual) this.record(s.id, run);
    const label = scheduleLabel(s.spec.goal, 60);
    if (run.outcome === 'started')
      this.d.notify?.('info', `The schedule "${label}" started an agent.`, run.agentId);
    else
      this.d.notify?.(
        'warning',
        `The schedule "${label}" could not start its agent: ${run.detail ?? 'unknown error'}`,
      );
    return { kind: 'run', run, spent: !manual };
  }

  /** One timer, for the soonest time (at most a minute away, so a jumped clock is seen). */
  private arm(): void {
    if (this.disposed || !this.started) return;
    if (this.timer !== undefined) this.timers.clearTimeout(this.timer);
    this.timer = undefined;
    const now = this.now;
    let soonest = Infinity;
    for (const s of this.d.repo.list())
      if (s.enabled && s.nextRunAt !== undefined)
        soonest = Math.min(soonest, this.pending.has(s.id) ? now + SCHEDULE_TICK_MS : s.nextRunAt);
    if (soonest === Infinity) return;
    const ms = Math.min(Math.max(soonest - now, 0), SCHEDULE_TICK_MS);
    this.timer = this.timers.setTimeout(() => {
      this.timer = undefined;
      void this.evaluate();
    }, ms + 20);
  }
}

function heldText(hold: GovernorHold): string {
  switch (hold) {
    case 'no_slot':
      return 'no free slot on this computer';
    case 'rate_limited':
      return 'the plan is rate-limited';
    case 'usage_ceiling':
      return 'plan usage is above the ceiling';
    case 'signed_out':
      return 'the CLI is not signed in';
  }
}
