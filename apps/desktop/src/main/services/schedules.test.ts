import { afterEach, describe, expect, it } from 'vitest';
import {
  describeRule,
  nextRunAfter,
  type AgentSpecInput,
  type AgentSummary,
  type GovernorHold,
  type Schedule,
  type ScheduleRuleInput,
  type ScheduleSaveInput,
  ScheduleRule,
} from '@oide/protocol';
import { ScheduleService, SCHEDULES_CONFIRMED_KEY, type SchedulesRepoLike } from './schedules.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

/** Local time on a date (month 1-based). */
const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const rule = (r: ScheduleRuleInput) => ScheduleRule.parse(r);

/** A fake clock with timers and a monotonic clock that sleeps can leave behind. */
class Clock {
  wall: number;
  mono = 0;
  private timers: Array<{ at: number; fn: () => void; id: number }> = [];
  private seq = 0;
  constructor(start: number) {
    this.wall = start;
  }
  setTimeout = (fn: () => void, ms: number) => {
    const id = ++this.seq;
    this.timers.push({ at: this.mono + ms, fn, id });
    return id;
  };
  clearTimeout = (id: unknown) => {
    this.timers = this.timers.filter((t) => t.id !== id);
  };
  /** Awake time passes: wall and monotonic clocks move together, timers fire in order. */
  async advance(ms: number): Promise<void> {
    const end = this.mono + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at);
      const t = this.timers[0];
      if (!t || t.at > end) break;
      this.timers.shift();
      this.wall += t.at - this.mono;
      this.mono = t.at;
      t.fn();
      await flush();
    }
    this.wall += end - this.mono;
    this.mono = end;
    await flush();
  }
  /** Only the wall clock moves (a sleep where timers do not fire, or a clock change). */
  jump(ms: number): void {
    this.wall += ms;
  }
}

const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((r) => setImmediate(r));
};

class MemRepo implements SchedulesRepoLike {
  rows = new Map<string, Schedule>();
  private n = 0;
  list() {
    return [...this.rows.values()];
  }
  get(id: string) {
    return this.rows.get(id);
  }
  put(s: Omit<Schedule, 'id'> & { id?: string }): Schedule {
    const full = { ...s, id: s.id ?? `sch-${++this.n}` } as Schedule;
    if (full.nextRunAt === undefined) delete full.nextRunAt;
    this.rows.set(full.id, structuredClone(full));
    return full;
  }
  remove(id: string) {
    return this.rows.delete(id);
  }
  count() {
    return this.rows.size;
  }
}

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };
const specOf = (over: Partial<ScheduleSaveInput['spec']> = {}) => ({
  projectId: 'p1',
  title: 'Bump deps',
  goal: 'Bump the dependencies\nand open a PR',
  mode: 'auto' as const,
  strategy,
  ...over,
});

function setup(
  opts: {
    start?: number;
    trusted?: boolean;
    confirm?: boolean;
    hold?: () => GovernorHold | undefined;
    confirmed?: boolean;
  } = {},
) {
  const clock = new Clock(opts.start ?? at(2026, 3, 2, 1, 0));
  const repo = new MemRepo();
  const kv = new Map<string, unknown>(opts.confirmed === false ? [] : [[SCHEDULES_CONFIRMED_KEY, true]]);
  const live: AgentSummary[] = [];
  const spawned: AgentSpecInput[] = [];
  const events: Array<{ name: string; props: unknown }> = [];
  const confirms: unknown[] = [];
  let trusted = opts.trusted ?? true;
  let n = 0;
  const svc = new ScheduleService({
    repo,
    kv: { get: (k) => kv.get(k) as never, set: (k, v) => void kv.set(k, v) },
    project: (id) => (id === 'p1' ? { trusted } : undefined),
    agents: () => live,
    governor: {
      check: () => {
        const hold = opts.hold?.();
        return hold ? { hold } : {};
      },
    },
    spawn: async (spec) => {
      spawned.push(spec);
      const a = {
        id: `agt-${++n}`,
        projectId: spec.projectId,
        title: spec.title,
        status: 'running',
        mode: spec.mode ?? 'auto',
        model: 'sonnet',
        schedule: spec.schedule,
      } as AgentSummary;
      live.push(a);
      return [a];
    },
    confirmFirst: async (info) => {
      confirms.push(info);
      return opts.confirm ?? true;
    },
    emit: () => undefined,
    track: (name, props) => void events.push({ name, props }),
    now: () => clock.wall,
    mono: () => clock.mono,
    timers: { setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout },
  });
  return { clock, repo, svc, live, spawned, events, confirms, kv, setTrusted: (t: boolean) => (trusted = t) };
}

const services: ScheduleService[] = [];
afterEach(() => {
  while (services.length) services.pop()!.dispose();
});

async function started(o: ReturnType<typeof setup>) {
  services.push(o.svc);
  await o.svc.start();
  return o;
}

describe('next-run maths', () => {
  it('daily: later today, else tomorrow; month and year ends roll over', () => {
    const r = rule({ kind: 'daily', time: '02:00' });
    expect(nextRunAfter(r, at(2026, 3, 2, 1, 0), 0)).toBe(at(2026, 3, 2, 2, 0));
    expect(nextRunAfter(r, at(2026, 3, 2, 2, 0), 0)).toBe(at(2026, 3, 3, 2, 0));
    expect(nextRunAfter(r, at(2026, 1, 31, 3, 0), 0)).toBe(at(2026, 2, 1, 2, 0));
    expect(nextRunAfter(r, at(2028, 2, 28, 3, 0), 0)).toBe(at(2028, 2, 29, 2, 0));
    expect(nextRunAfter(r, at(2026, 12, 31, 23, 0), 0)).toBe(at(2027, 1, 1, 2, 0));
  });

  it('weekdays: only the chosen days (Friday evening waits for Monday)', () => {
    const r = rule({ kind: 'weekdays', days: [5, 1, 2, 3, 4], time: '02:00' });
    // 2026-03-06 is a Friday.
    expect(new Date(at(2026, 3, 6)).getDay()).toBe(5);
    expect(nextRunAfter(r, at(2026, 3, 6, 3, 0), 0)).toBe(at(2026, 3, 9, 2, 0));
    const sundays = rule({ kind: 'weekdays', days: [0], time: '23:30' });
    expect(nextRunAfter(sundays, at(2026, 3, 9, 0, 0), 0)).toBe(at(2026, 3, 15, 23, 30));
    expect(describeRule(r)).toBe('Weekdays at 02:00');
    expect(describeRule(sundays)).toBe('Sun at 23:30');
    expect(describeRule(rule({ kind: 'weekdays', days: [0, 1, 4], time: '09:30' }))).toBe(
      'Mon, Thu, Sun at 09:30',
    );
  });

  it('every N hours counts from the anchor, whatever the date', () => {
    const r = rule({ kind: 'hours', every: 6 });
    const anchor = at(2026, 3, 2, 1, 15);
    expect(nextRunAfter(r, anchor, anchor)).toBe(anchor + 6 * HOUR);
    expect(nextRunAfter(r, anchor + 6 * HOUR, anchor)).toBe(anchor + 12 * HOUR);
    expect(nextRunAfter(r, anchor + 13 * HOUR, anchor)).toBe(anchor + 18 * HOUR);
    expect(describeRule(rule({ kind: 'hours', every: 1 }))).toBe('Every hour');
    expect(() => rule({ kind: 'hours', every: 0 })).toThrow();
  });

  it('a daylight-saving change runs once on that day (a time that does not exist runs when the clock jumps)', () => {
    // Find the next spring-forward and autumn change in this machine's zone, if it has any.
    const changes: number[] = [];
    for (let t = at(2026, 1, 1); t < at(2027, 1, 1); t += HOUR)
      if (new Date(t).getTimezoneOffset() !== new Date(t + HOUR).getTimezoneOffset()) changes.push(t + HOUR);
    if (!changes.length) return; // A zone without daylight saving: nothing to test.
    for (const change of changes) {
      const d = new Date(change);
      const day = at(d.getFullYear(), d.getMonth() + 1, d.getDate());
      // Every whole local hour that day: each yields exactly one run that day, after the previous day.
      for (let h = 0; h < 24; h++) {
        const r = rule({ kind: 'daily', time: `${String(h).padStart(2, '0')}:30` });
        const first = nextRunAfter(r, day - 1, 0);
        const second = nextRunAfter(r, first, 0);
        expect(new Date(first).getDate()).toBe(d.getDate());
        expect(new Date(second).getDate()).not.toBe(d.getDate());
        expect(second - first).toBeGreaterThan(20 * HOUR);
      }
    }
  });
});

describe('ScheduleService', () => {
  it('daily at 02:00 starts one agent at 02:00 with the saved spec and the schedule mark', async () => {
    const o = await started(setup());
    const s = await o.svc.save({
      spec: specOf({ techniques: ['t1'], extensions: ['e1'] }),
      rule: { kind: 'daily', time: '02:00' },
    });
    expect(s.nextRunAt).toBe(at(2026, 3, 2, 2, 0));
    await o.clock.advance(59 * MIN);
    expect(o.spawned).toHaveLength(0);
    await o.clock.advance(2 * MIN);
    expect(o.spawned).toHaveLength(1);
    expect(o.spawned[0]).toMatchObject({
      projectId: 'p1',
      goal: 'Bump the dependencies\nand open a PR',
      mode: 'auto',
      techniques: ['t1'],
      extensions: ['e1'],
      workIn: 'worktree-from-main',
      attempts: 1,
      schedule: s.id,
    });
    const after = o.repo.get(s.id)!;
    expect(after.lastRun).toMatchObject({ at: at(2026, 3, 2, 2, 0), outcome: 'started', agentId: 'agt-1' });
    expect(after.nextRunAt).toBe(at(2026, 3, 3, 2, 0));
    expect(o.events).toContainEqual({ name: 'schedule_saved', props: { rule: 'daily' } });
    expect(o.events).toContainEqual({ name: 'schedule_run', props: { outcome: 'started', manual: false } });
    // Nothing more until tomorrow.
    o.live.length = 0;
    await o.clock.advance(23 * HOUR);
    expect(o.spawned).toHaveLength(1);
  });

  it('a schedule saved with no extensions starts its agent with none; one saved without the flag starts as before', async () => {
    const o = await started(setup());
    await o.svc.save({ spec: specOf({ extensions: [], extensionsOnly: true }), rule: { kind: 'daily', time: '02:00' } });
    await o.svc.save({ spec: specOf({ extensions: [] }), rule: { kind: 'daily', time: '03:00' } });
    await o.clock.advance(61 * MIN);
    expect(o.spawned).toHaveLength(1);
    expect(o.spawned[0]).toMatchObject({ extensions: [], extensionsOnly: true });
    await o.clock.advance(HOUR);
    expect(o.spawned).toHaveLength(2);
    expect(o.spawned[1]).toMatchObject({ extensions: [] });
    expect(o.spawned[1]).not.toHaveProperty('extensionsOnly');
  });

  it('oIDE closed at 02:00: nothing starts at the next launch, and the schedule shows Missed', async () => {
    const first = setup();
    const s = await first.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } });
    // Closed: the next launch is at 09:00 the same day (a new service over the same rows).
    const repo = first.repo;
    const o = setup({ start: at(2026, 3, 2, 9, 0) });
    for (const row of repo.list()) o.repo.put(row);
    await started(o);
    expect(o.spawned).toHaveLength(0);
    expect(o.repo.get(s.id)!.lastRun).toMatchObject({ at: at(2026, 3, 2, 2, 0), outcome: 'missed' });
    expect(o.repo.get(s.id)!.nextRunAt).toBe(at(2026, 3, 3, 2, 0));
    expect(o.events).toContainEqual({
      name: 'schedule_run',
      props: { outcome: 'skipped_missed', manual: false },
    });
  });

  it('a launch one minute after the time is still missed (never several runs at launch)', async () => {
    const first = setup();
    await first.svc.save({ spec: specOf(), rule: { kind: 'hours', every: 1 } });
    await first.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '01:30' } });
    const o = setup({ start: at(2026, 3, 2, 2, 1) });
    for (const row of first.repo.list()) o.repo.put(row);
    await started(o);
    expect(o.spawned).toHaveLength(0);
    expect(o.repo.list().map((r) => r.lastRun?.outcome)).toEqual(['missed', 'missed']);
  });

  it('the previous run still waiting in Ready for review: the next run is skipped with that reason', async () => {
    const o = await started(setup());
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } });
    await o.clock.advance(61 * MIN);
    expect(o.spawned).toHaveLength(1);
    o.live[0]!.status = 'ready-for-review';
    await o.clock.advance(24 * HOUR);
    expect(o.spawned).toHaveLength(1);
    expect(o.repo.get(s.id)!.lastRun).toMatchObject({ outcome: 'live', at: at(2026, 3, 3, 2, 0) });
    expect(o.repo.get(s.id)!.nextRunAt).toBe(at(2026, 3, 4, 2, 0));
    expect(o.events).toContainEqual({
      name: 'schedule_run',
      props: { outcome: 'skipped_live', manual: false },
    });
    // Archived: the next one starts.
    o.live[0]!.archived = { at: 1, reason: 'archived-by-user' } as never;
    await o.clock.advance(24 * HOUR);
    expect(o.spawned).toHaveLength(2);
  });

  it('a rate-limited account: held, then skipped after 30 minutes with the reason, never retried in a loop', async () => {
    let hold: GovernorHold | undefined = 'rate_limited';
    let checks = 0;
    const o = setup({
      hold: () => {
        checks++;
        return hold;
      },
    });
    await started(o);
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } });
    await o.clock.advance(61 * MIN);
    expect(o.svc.list()[0]!.holding).toBe('rate_limited');
    await o.clock.advance(31 * MIN);
    expect(o.spawned).toHaveLength(0);
    expect(o.repo.get(s.id)!.lastRun).toMatchObject({ outcome: 'limits', hold: 'rate_limited' });
    expect(o.svc.list()[0]!.holding).toBeUndefined();
    // At most one look a minute while held (plus the first): no tight loop.
    expect(checks).toBeLessThanOrEqual(35);
    // The limit lifts: nothing starts until the next time (a skipped run stays skipped).
    hold = undefined;
    await o.clock.advance(HOUR);
    expect(o.spawned).toHaveLength(0);
    expect(o.events).toContainEqual({
      name: 'schedule_run',
      props: { outcome: 'skipped_limits', manual: false },
    });
  });

  it('a slot frees within 30 minutes: the held run starts then', async () => {
    let hold: GovernorHold | undefined = 'no_slot';
    const o = await started(setup({ hold: () => hold }));
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } });
    await o.clock.advance(61 * MIN);
    expect(o.spawned).toHaveLength(0);
    hold = undefined;
    o.svc.poke();
    await o.clock.advance(MIN);
    expect(o.spawned).toHaveLength(1);
    expect(o.repo.get(s.id)!.lastRun).toMatchObject({ outcome: 'started', at: at(2026, 3, 2, 2, 0) });
  });

  it('cannot be saved with Bypass, nor for an untrusted project; the run checks trust again', async () => {
    const o = await started(setup());
    await expect(
      o.svc.save({
        spec: { ...specOf(), mode: 'bypassPermissions' },
        rule: { kind: 'daily', time: '02:00' },
      }),
    ).rejects.toThrow(/Bypass/);
    o.setTrusted(false);
    await expect(o.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } })).rejects.toThrow(
      /trusted/,
    );
    await expect(
      o.svc.save({ spec: specOf({ projectId: 'nope' }), rule: { kind: 'daily', time: '02:00' } }),
    ).rejects.toThrow(/open/);
    o.setTrusted(true);
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } });
    o.setTrusted(false);
    await o.clock.advance(61 * MIN);
    expect(o.spawned).toHaveLength(0);
    expect(o.repo.get(s.id)!.lastRun).toMatchObject({
      outcome: 'failed',
      detail: 'the project is not trusted',
    });
  });

  it('sleep across the time: missed on wake, not run; one run per time', async () => {
    const o = await started(setup());
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } });
    await o.clock.advance(30 * MIN);
    o.svc.suspend();
    // Asleep for an hour: the wall clock moves, the monotonic one and the timers do not.
    o.clock.jump(HOUR);
    o.svc.resume();
    await o.clock.advance(MIN);
    expect(o.spawned).toHaveLength(0);
    expect(o.repo.get(s.id)!.lastRun).toMatchObject({ outcome: 'missed', at: at(2026, 3, 2, 2, 0) });
    await o.clock.advance(HOUR);
    expect(o.spawned).toHaveLength(0);
  });

  it('a run held by the governor across a sleep is missed, not started late nor counted as limits', async () => {
    let hold: GovernorHold | undefined = 'no_slot';
    const o = await started(setup({ hold: () => hold }));
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } });
    await o.clock.advance(61 * MIN);
    expect(o.svc.list()[0]!.holding).toBe('no_slot');
    o.svc.suspend();
    o.clock.jump(15 * MIN);
    hold = undefined;
    o.svc.resume();
    await o.clock.advance(MIN);
    expect(o.spawned).toHaveLength(0);
    expect(o.repo.get(s.id)!.lastRun).toMatchObject({ outcome: 'missed', at: at(2026, 3, 2, 2, 0) });
  });

  it('a suspend whose resume never comes does not stop the schedules', async () => {
    const o = await started(setup());
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'hours', every: 1 } });
    o.svc.suspend();
    // Awake after all (no resume event): the timer still fires within a minute, and the next run starts on time.
    await o.clock.advance(HOUR + MIN);
    expect(o.spawned).toHaveLength(1);
    expect(o.repo.get(s.id)!.lastRun?.outcome).toBe('started');
  });

  it('a skip because the previous run is live links that agent', async () => {
    const o = await started(setup());
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'hours', every: 1 } });
    await o.clock.advance(HOUR + MIN);
    await o.clock.advance(HOUR);
    expect(o.repo.get(s.id)!.lastRun).toMatchObject({ outcome: 'live', agentId: 'agt-1' });
  });

  it('a sleep the OS did not report (the wall clock jumps past the time) is missed too', async () => {
    const o = await started(setup());
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } });
    await o.clock.advance(50 * MIN);
    o.clock.jump(HOUR);
    await o.clock.advance(MIN);
    expect(o.spawned).toHaveLength(0);
    expect(o.repo.get(s.id)!.lastRun?.outcome).toBe('missed');
  });

  it('the clock set back after a run does not run the same time again', async () => {
    const o = await started(setup());
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } });
    await o.clock.advance(61 * MIN);
    expect(o.spawned).toHaveLength(1);
    o.live.length = 0;
    // Back an hour, to 01:01: 02:00 today comes round again on the wall clock.
    o.clock.jump(-HOUR);
    await o.clock.advance(2 * HOUR);
    expect(o.spawned).toHaveLength(1);
    expect(o.repo.get(s.id)!.nextRunAt).toBe(at(2026, 3, 3, 2, 0));
  });

  it('the first switch-on asks once; a no saves nothing', async () => {
    const no = await started(setup({ confirmed: false, confirm: false }));
    await expect(no.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } })).rejects.toThrow(
      /not switched on/,
    );
    expect(no.repo.count()).toBe(0);
    const o = await started(setup({ confirmed: false }));
    const first = { spec: specOf(), rule: { kind: 'daily' as const, time: '02:00' } };
    // `saveAsks` and `setEnabledAsks` say beforehand whether the question comes (the orchestrator then shows no countdown).
    const off = await o.svc.save({ ...first, enabled: false });
    expect([o.svc.saveAsks(first), o.svc.saveAsks({ ...first, enabled: false }), o.svc.setEnabledAsks(off.id, true), o.svc.setEnabledAsks(off.id, false), o.svc.setEnabledAsks('nobody', true)]).toEqual([true, false, true, false, false]);
    o.setTrusted(false);
    expect([o.svc.saveAsks(first), o.svc.setEnabledAsks(off.id, true)]).toEqual([false, false]);
    o.setTrusted(true);
    expect(o.confirms).toHaveLength(0);
    await o.svc.save(first);
    expect([o.svc.saveAsks(first), o.svc.setEnabledAsks(off.id, true)]).toEqual([false, false]);
    await o.svc.save({ spec: specOf(), rule: { kind: 'weekdays', days: [1], time: '02:00' } });
    expect(o.confirms).toHaveLength(1);
    expect(o.confirms[0]).toMatchObject({
      mode: 'auto',
      label: 'Bump the dependencies',
      rule: 'Daily at 02:00',
    });
  });

  it('switching off clears the next time; on counts from now; delete removes it', async () => {
    const o = await started(setup());
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'hours', every: 2 } });
    const off = await o.svc.setEnabled(s.id, false);
    expect(off.nextRunAt).toBeUndefined();
    await o.clock.advance(3 * HOUR);
    expect(o.spawned).toHaveLength(0);
    const on = await o.svc.setEnabled(s.id, true);
    expect(on.nextRunAt).toBe(o.clock.wall + 2 * HOUR);
    await o.svc.delete(s.id);
    expect(o.svc.list()).toEqual([]);
    await expect(o.svc.delete(s.id)).rejects.toThrow(/no longer exists/);
  });

  it('Run now starts at once without moving the next time, and refuses while the previous run is live', async () => {
    const o = await started(setup());
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } });
    const { agentId } = await o.svc.runNow(s.id);
    expect(agentId).toBe('agt-1');
    expect(o.repo.get(s.id)!).toMatchObject({
      nextRunAt: at(2026, 3, 2, 2, 0),
      lastRun: { outcome: 'started', manual: true, agentId: 'agt-1' },
    });
    await expect(o.svc.runNow(s.id)).rejects.toThrow(/still on the Agents screen/);
    expect(o.events).toContainEqual({ name: 'schedule_run', props: { outcome: 'started', manual: true } });
    // And the timed run at 02:00 is skipped for the same reason.
    await o.clock.advance(61 * MIN);
    expect(o.spawned).toHaveLength(1);
    expect(o.repo.get(s.id)!.lastRun?.outcome).toBe('live');
  });

  it('Run now while the governor holds: refused with the reason, nothing recorded as a run', async () => {
    const o = await started(setup({ hold: () => 'usage_ceiling' }));
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } });
    await expect(o.svc.runNow(s.id)).rejects.toThrow(/plan usage/);
    expect(o.spawned).toHaveLength(0);
  });

  it('a start that fails is recorded and not retried', async () => {
    const o = setup();
    let calls = 0;
    (o.svc as unknown as { d: { spawn: () => Promise<never> } }).d.spawn = async () => {
      calls++;
      throw new Error('the CLI is not installed');
    };
    await started(o);
    const s = await o.svc.save({ spec: specOf(), rule: { kind: 'daily', time: '02:00' } });
    await o.clock.advance(2 * HOUR);
    expect(calls).toBe(1);
    expect(o.repo.get(s.id)!.lastRun).toMatchObject({
      outcome: 'failed',
      detail: 'the CLI is not installed',
    });
    expect(o.repo.get(s.id)!.nextRunAt).toBe(at(2026, 3, 3, 2, 0));
  });
});
