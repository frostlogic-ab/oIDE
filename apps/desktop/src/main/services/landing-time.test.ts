import { describe, expect, it } from 'vitest';
import { landingTotalMs, type AgentSummary, type AgentVerification, type FlowLanding, type LocalLandingHold, type Settings } from '@oide/protocol';
import { openStore } from '@oide/store';
import { LandingClock } from './landing-clock.js';
import { LocalLandingService } from './local-landing.js';

/** How long a landing took and where its time went (Usage › Flow): a fake clock, a stub git, the real store. */

const MIN = 60_000;
const sha = (n: number) => String(n).repeat(40);

/** Verified agents, oldest first, whose branches have main as it is; every git step takes the minutes `g` says. */
function setup(ids: string[], o: { push?: boolean } = {}) {
  const store = openStore(':memory:');
  const p = store.projects.open('/code/a', { name: 'alpha' });
  let now = 1_000 * MIN;
  const live = new Map<string, AgentSummary>();
  for (const id of ids) {
    const verification: AgentVerification = { state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'off', fingerprint: `${id}-1`, startedAt: now - 1, finishedAt: now };
    store.agents.insert({ id, projectId: p.id, spec: { projectId: p.id, title: id, goal: 'g', strategy: { kind: 'single', lead: { model: 'opus' } } }, status: 'ready-for-review' });
    live.set(id, { id, projectId: p.id, title: id, status: 'ready-for-review', branch: `oide/${id}`, baseRef: 'main', worktreePath: `/wt/${id}`, verification } as AgentSummary);
  }
  const g = { head: 1, hold: undefined as Exclude<LocalLandingHold, 'paused'> | undefined, mergeIn: 1, merge: 1, push: 2, reverify: true, conflicts: [] as string[], duringMerge: () => {} };
  const branchHead = new Map(ids.map((id) => [id, 1]));
  /** Main was merged in and the gate has not verified that tree yet. */
  const unchecked = new Set<string>();
  const landed: Array<{ id: string; landing: FlowLanding }> = [];
  const settings = { agents: { landing: { mode: { [p.id]: 'merge_main' }, autoMerge: {}, localMerge: { [p.id]: { push: o.push ?? false } }, keepCurrent: false } } } as unknown as Settings;
  const kv = new Map<string, unknown>();
  const update = (id: string, patch: Partial<AgentSummary>) => void live.set(id, { ...live.get(id)!, ...patch });
  const gate = (id: string, patch: Partial<AgentVerification>) => update(id, { verification: { ...live.get(id)!.verification!, ...patch } });
  /** As archiving a merged agent does, whoever merged it: off the Wall, with a `merged` flow event. */
  const archiveMerged = (id: string) => {
    live.delete(id);
    store.flow.add({ agentId: id, projectId: p.id, kind: 'merged', at: now, value: 100 });
  };
  const landing = new LocalLandingService({
    settings: () => settings,
    kv: { get: <T>(k: string) => kv.get(k) as T | undefined, set: (k, v) => void kv.set(k, v) },
    project: (id) => (id === p.id ? { path: '/code/a', trusted: true } : undefined),
    agents: () => [...live.values()],
    agent: (id) => live.get(id),
    verified: async (id) => (unchecked.has(id) ? undefined : live.get(id)?.verification?.fingerprint),
    needsPerson: async () => false,
    cardClosed: async () => false,
    hasChecks: async () => true,
    onLanded: (id, l, since) => {
      landed.push({ id, landing: l });
      store.flow.setLanding(id, l, since);
    },
    git: {
      mainCheck: async () => (g.hold ? { ok: false, hold: g.hold } : { ok: true, head: sha(g.head) }),
      branchHas: async (id, s) => sha(branchHead.get(id)!) === s,
      filesState: async () => '',
      mergeMainIn: async (id) => {
        now += g.mergeIn * MIN;
        if (g.conflicts.length) return { ok: false, conflicts: g.conflicts, merged: false };
        branchHead.set(id, g.head);
        unchecked.add(id);
        return { ok: true, conflicts: [], merged: true };
      },
      // As GitService.landCommit: leftovers committed and the branch pinned (merging), the last check, then the
      // commit built and, with push, pushed (the queue shows pushing from the last check on).
      land: async (id, o) => {
        now += g.merge * MIN;
        if (!(await o.beforeMerge())) throw new Error('changed');
        if (o.push) now += g.push * MIN;
        g.head++;
        g.duringMerge();
        archiveMerged(id);
        return { ok: true, sha: sha(g.head), pushed: o.push };
      },
      revert: async () => ({ sha: sha(9), pushed: false }),
    },
    reverify: async (id) => {
      if (g.reverify) gate(id, { state: 'checking' });
      return g.reverify;
    },
    gateActive: () => false,
    isChanged: () => false,
    emit: () => undefined,
    notify: () => undefined,
    track: () => undefined,
    now: () => now,
    tickMs: 0,
  });
  return {
    p,
    g,
    store,
    landing,
    landed,
    update,
    gate,
    archiveMerged,
    wait: (min: number) => void (now += min * MIN),
    /** The gate passed on the agent's tree as it is now. */
    pass: (id: string, fingerprint: string) => {
      unchecked.delete(id);
      gate(id, { state: 'verified', fingerprint });
    },
    merged: (id: string) => store.flow.forAgent(id).filter((e) => e.kind === 'merged'),
  };
}

describe('time from Verified to merged', () => {
  it('behind another, then held by main_dirty, then main merged in and checked: each part is on its merged flow event', async () => {
    const t = setup(['a1', 'a2']);
    // a1 merges for 10 minutes while a2 waits; the project folder gets local changes meanwhile.
    t.g.merge = 10;
    t.g.duringMerge = () => void (t.g.hold = 'main_dirty');
    await t.landing.evaluate();
    expect(t.merged('a1')).toHaveLength(1);
    expect(t.landing.status().projects[0]).toMatchObject({ queued: ['a2'], holding: 'main_dirty' });
    t.wait(7);
    // Committed: main (with a1) is merged into a2's branch, and its checks run for 5 minutes.
    t.g.hold = undefined;
    t.g.merge = 1;
    t.g.duringMerge = () => {};
    await t.landing.evaluate();
    expect(t.landing.status().projects[0]!.current).toEqual({ agentId: 'a2', step: 'checking', since: expect.any(Number) });
    t.wait(5);
    t.pass('a2', 'a2-2');
    await t.landing.evaluate();

    const landing = { ms: { waiting: 10 * MIN, holding: 7 * MIN, updating: MIN, checking: 5 * MIN, merging: MIN }, holds: { main_dirty: 7 * MIN }, checkRuns: 1 };
    expect(t.merged('a2')).toEqual([expect.objectContaining({ kind: 'merged', value: 100, landing })]);
    expect(landingTotalMs(landing)).toBe(24 * MIN);
    // a1 had main already: merged at once, with no check run.
    expect(t.merged('a1')[0]!.landing).toEqual({ ms: { merging: 10 * MIN }, holds: {}, checkRuns: 0 });
    expect(t.landed.map((l) => l.id)).toEqual(['a1', 'a2']);
  });

  it('a push after the merge counts, though the agent was archived before it', async () => {
    const t = setup(['a1', 'a2'], { push: true });
    await t.landing.evaluate();
    expect(t.merged('a1')[0]!.landing).toEqual({ ms: { merging: MIN, pushing: 2 * MIN }, holds: {}, checkRuns: 0 });
  });

  it('checks that fail with main merged in: the fix is time out of the queue, its own gate a second check run', async () => {
    const t = setup(['a1', 'a2']);
    await t.landing.evaluate();
    t.wait(4);
    t.update('a2', { status: 'running' });
    t.gate('a2', { state: 'fixing' });
    await t.landing.evaluate();
    t.wait(20);
    t.update('a2', { status: 'ready-for-review' });
    t.gate('a2', { state: 'checking' });
    await t.landing.evaluate();
    t.wait(6);
    t.pass('a2', 'a2-2');
    await t.landing.evaluate();
    expect(t.merged('a2')[0]!.landing).toEqual({ ms: { waiting: MIN, updating: MIN, checking: 10 * MIN, out: 20 * MIN, merging: MIN }, holds: {}, checkRuns: 2 });
  });

  it('Pause is a hold; a gate that did not start is no check run', async () => {
    const t = setup(['a1', 'a2']);
    t.landing.setPaused(true);
    t.wait(3);
    t.landing.setPaused(false);
    t.g.reverify = false;
    await t.landing.evaluate();
    expect(t.merged('a1')[0]!.landing).toMatchObject({ ms: { holding: 3 * MIN }, holds: { paused: 3 * MIN } });
    // a2: main went in, the gate did not start. Tried again 15 minutes later, when it does.
    t.g.reverify = true;
    t.wait(15);
    await t.landing.evaluate();
    t.wait(5);
    t.pass('a2', 'a2-2');
    await t.landing.evaluate();
    expect(t.merged('a2')[0]!.landing).toEqual({ ms: { waiting: MIN, holding: 3 * MIN, updating: MIN, out: 15 * MIN, checking: 5 * MIN, merging: MIN }, holds: { paused: 3 * MIN }, checkRuns: 1 });
  });

  it('work merged with the Merge button or through a pull request records no breakdown, even from the queue', async () => {
    const t = setup(['a1', 'a2']);
    t.g.hold = 'main_dirty';
    await t.landing.evaluate();
    t.wait(5);
    t.archiveMerged('a1');
    t.archiveMerged('a2');
    t.g.hold = undefined;
    await t.landing.evaluate();
    expect(t.landed).toEqual([]);
    for (const id of ['a1', 'a2']) {
      expect(t.merged(id)).toHaveLength(1);
      expect(t.merged(id)[0]!.landing).toBeUndefined();
    }
  });
});

describe('LandingClock', () => {
  it('starts at the first Verified: the time before the queue looked is the hold it finds, else waiting', () => {
    const c = new LandingClock();
    c.enter('held', { state: 'holding', hold: 'no_checks' }, 100, 40);
    c.enter('busy', { state: 'updating' }, 100, 40);
    expect(c.finish('held', 110)).toEqual({ ms: { holding: 70 }, holds: { no_checks: 70 }, checkRuns: 0 });
    expect(c.finish('busy', 110)).toEqual({ ms: { waiting: 60, updating: 10 }, holds: {}, checkRuns: 0 });
    expect(c.finish('busy', 120)).toBeUndefined();
  });

  it('splits a hold by reason, and a clock that goes back adds nothing', () => {
    const c = new LandingClock();
    c.enter('a', { state: 'holding', hold: 'main_dirty' }, 0);
    c.enter('a', { state: 'holding', hold: 'main_ahead' }, 10);
    c.enter('a', { state: 'waiting' }, 5);
    expect(c.finish('a', 8)).toEqual({ ms: { holding: 10, waiting: 3 }, holds: { main_dirty: 10 }, checkRuns: 0 });
  });
});
