import { describe, expect, it, vi } from 'vitest';
import { isOverBudget, overBudgetText, type AgentBudget, type AgentSpec, type AgentStatus, type AgentSummary } from '@oide/protocol';
import { CardBudgetService, type BudgetKind } from './card-budget.js';

/** Fakes for the supervisor, the usage store and settings; a clock the test moves. */
function setup(o: { maxTokens?: number; maxHours?: number; budgetHandStarted?: boolean } = {}) {
  const clock = { now: 1_000_000 };
  const specs = new Map<string, Partial<AgentSpec>>();
  const summaries = new Map<string, AgentSummary>();
  const tokens = new Map<string, number>();
  const settings = { maxTokens: o.maxTokens ?? 2_000_000, maxHours: o.maxHours ?? 3, budgetHandStarted: o.budgetHandStarted ?? false };
  const paused: string[] = [];
  const gateStopped: string[] = [];
  const gateRestarted: string[] = [];
  const hits: Array<{ id: string; kind: BudgetKind; budget: AgentBudget }> = [];
  const svc: CardBudgetService = new CardBudgetService({
    agents: {
      get: (id) => summaries.get(id),
      spec: (id) => specs.get(id) as AgentSpec | undefined,
      setBudget: (id, b) => {
        const s = summaries.get(id);
        if (!s) return;
        if (b) s.budget = b;
        else delete s.budget;
      },
      pause: async (id) => {
        paused.push(id);
        set(id, 'paused');
      },
    },
    // A card's tokens: the builder's own and its reviewers', as UsageRepo.cardTokens sums them.
    cardTokens: (builder) => [...tokens].filter(([id]) => id === builder || specs.get(id)?.reviewOf === builder).reduce((n, [, t]) => n + t, 0),
    settings: () => settings,
    stopGate: (id) => gateStopped.push(id),
    restartGate: (id) => gateRestarted.push(id),
    onHit: (id, kind, budget) => hits.push({ id, kind, budget }),
    now: () => clock.now,
  });
  const add = (id: string, spec: Partial<AgentSpec>, status: AgentStatus = 'running') => {
    specs.set(id, spec);
    summaries.set(id, { id, status, title: id } as AgentSummary);
    svc.noteSummary(summaries.get(id)!);
  };
  /** A status change, published as the supervisor would. */
  const set = (id: string, status: AgentStatus) => {
    const s = summaries.get(id)!;
    s.status = status;
    svc.noteSummary(s);
  };
  const flush = () => new Promise<void>((r) => queueMicrotask(r));
  return { svc, clock, specs, summaries, tokens, settings, paused, gateStopped, gateRestarted, hits, add, set, flush };
}

const AUTOPILOT = { autopilot: { boardId: 'b1', cardId: 'c1' } };

describe('CardBudgetService (budget per card, ADR 0039)', () => {
  it('an Autopilot agent past its token cap is paused after its turn, never in it, and waits under Needs you with the reason', async () => {
    const t = setup();
    t.add('a1', AUTOPILOT);
    t.tokens.set('a1', 2_100_000);
    // The turn's `result`: the summary still says running, so nothing is cut.
    t.svc.noteTurnEnded('a1');
    await t.flush();
    expect(t.paused).toEqual([]);
    expect(t.gateStopped).toEqual(['a1']);
    expect(t.summaries.get('a1')!.budget).toMatchObject({ tokens: 2_100_000, maxTokens: 2_000_000, budgets: 1 });
    // The summary that shows the turn over: paused then.
    t.set('a1', 'ready-for-review');
    expect(t.paused).toEqual(['a1']);
    const a = t.summaries.get('a1')!;
    expect(a.budget?.over).toMatchObject({ kind: 'tokens' });
    expect(isOverBudget(a)).toBe(true);
    expect(overBudgetText(a.budget!)).toBe('Over its budget: 2.1M tokens / 0 min');
    expect(t.hits.map((h) => [h.id, h.kind])).toEqual([['a1', 'tokens']]);
  });

  it('a permission prompt is part of the turn: the pause waits until the prompt is answered and the turn ends', async () => {
    const t = setup();
    t.add('a1', AUTOPILOT);
    t.tokens.set('a1', 3_000_000);
    t.svc.noteTurnEnded('a1');
    t.set('a1', 'needs-permission');
    await t.flush();
    expect(t.paused).toEqual([]);
    t.set('a1', 'running');
    t.set('a1', 'has-question');
    expect(t.paused).toEqual(['a1']);
  });

  it("reviewer tokens count towards the builder's card; a reviewer's turn end pauses the waiting builder", async () => {
    const t = setup();
    t.add('b1', AUTOPILOT, 'ready-for-review');
    t.add('r1', { reviewOf: 'b1' });
    t.tokens.set('b1', 1_500_000);
    t.tokens.set('r1', 600_000);
    t.svc.noteTurnEnded('r1');
    await t.flush();
    expect(t.summaries.get('b1')!.budget?.tokens).toBe(2_100_000);
    expect(t.paused).toEqual(['b1']);
    expect(t.gateStopped).toContain('b1');
    // The reviewer carries no budget of its own.
    expect(t.summaries.get('r1')!.budget).toBeUndefined();
  });

  it('working time: running turns of the builder and its reviewers count; waiting does not', async () => {
    const t = setup({ maxHours: 1 });
    t.add('a1', AUTOPILOT);
    t.clock.now += 40 * 60_000;
    t.set('a1', 'ready-for-review');
    expect(t.summaries.get('a1')!.budget?.workingMs).toBe(40 * 60_000);
    // Waiting for a person: not counted.
    t.clock.now += 5 * 3_600_000;
    t.add('r1', { reviewOf: 'a1' });
    t.clock.now += 15 * 60_000;
    t.set('r1', 'ready-for-review');
    expect(t.summaries.get('a1')!.budget?.workingMs).toBe(55 * 60_000);
    t.set('a1', 'running');
    t.clock.now += 10 * 60_000;
    // Over an hour at the turn's end, the open turn included.
    t.svc.noteTurnEnded('a1');
    t.set('a1', 'ready-for-review');
    expect(t.paused).toEqual(['a1']);
    expect(t.hits.map((h) => h.kind)).toEqual(['time']);
    expect(t.summaries.get('a1')!.budget?.workingMs).toBe(65 * 60_000);
  });

  it('a schedule agent has a budget; a hand-started agent only with the option on; reviewers, artifact agents and started agents never', async () => {
    const t = setup();
    t.add('s1', { schedule: 'sch1' });
    t.add('h1', {});
    t.add('x1', { artifactId: 'art1' });
    t.add('g1', { startedBy: 'h1' });
    for (const id of ['s1', 'h1', 'x1', 'g1']) t.tokens.set(id, 5_000_000);
    for (const id of ['s1', 'h1', 'x1', 'g1']) {
      t.svc.noteTurnEnded(id);
      t.set(id, 'ready-for-review');
    }
    expect(t.paused).toEqual(['s1']);
    expect(t.summaries.get('h1')!.budget).toBeUndefined();

    t.settings.budgetHandStarted = true;
    t.set('h1', 'running');
    t.svc.noteTurnEnded('h1');
    t.set('h1', 'ready-for-review');
    expect(t.paused).toEqual(['s1', 'h1']);
    expect(t.paused).not.toContain('x1');
    expect(t.paused).not.toContain('g1');
  });

  it('Continue gives one more whole budget from the spend at the hit, and the next check passes until that is spent too', async () => {
    const t = setup();
    t.add('a1', AUTOPILOT);
    t.tokens.set('a1', 2_100_000);
    t.svc.noteTurnEnded('a1');
    t.set('a1', 'ready-for-review');
    expect(t.paused).toHaveLength(1);
    t.svc.noteContinue('a1');
    // 2M more from 2.1M: limit 4.1M (Settings x 2 budgets + the 0.1M it was past the cap).
    expect(t.summaries.get('a1')!.budget).toMatchObject({ budgets: 2, maxTokens: 4_100_000, maxMs: 6 * 3_600_000, carryTokens: 100_000 });
    expect(t.summaries.get('a1')!.budget?.over).toBeUndefined();
    t.set('a1', 'running');
    t.tokens.set('a1', 4_000_000);
    t.svc.noteTurnEnded('a1');
    t.set('a1', 'ready-for-review');
    expect(t.paused).toHaveLength(1);
    t.set('a1', 'running');
    t.tokens.set('a1', 4_200_000);
    t.svc.noteTurnEnded('a1');
    t.set('a1', 'ready-for-review');
    expect(t.paused).toHaveLength(2);
    // Continue on an agent that is not over changes nothing.
    t.svc.noteContinue('a1');
    t.svc.noteContinue('a1');
    expect(t.summaries.get('a1')!.budget?.budgets).toBe(3);
  });

  it('a long turn far past the cap still gets a whole budget on Continue, not what is left of Settings x 2', async () => {
    const t = setup();
    t.add('a1', AUTOPILOT);
    t.tokens.set('a1', 3_900_000);
    t.svc.noteTurnEnded('a1');
    t.set('a1', 'ready-for-review');
    t.svc.noteContinue('a1');
    expect(t.summaries.get('a1')!.budget).toMatchObject({ budgets: 2, maxTokens: 5_900_000 });
    t.set('a1', 'running');
    t.tokens.set('a1', 5_000_000);
    t.svc.noteTurnEnded('a1');
    t.set('a1', 'ready-for-review');
    expect(t.paused).toHaveLength(1);
  });

  it('a hit that stopped the gate on submitted work: a plain Continue runs the gate again; a message (new work) does not', async () => {
    const t = setup();
    t.add('a1', AUTOPILOT);
    t.tokens.set('a1', 2_100_000);
    t.svc.noteTurnEnded('a1');
    t.set('a1', 'ready-for-review');
    expect(t.summaries.get('a1')!.budget?.regate).toBe(true);
    t.svc.noteContinue('a1', { resumeGate: true });
    // Back at Ready for review after the resume: the gate starts its pass, once.
    t.set('a1', 'ready-for-review');
    t.set('a1', 'ready-for-review');
    expect(t.gateRestarted).toEqual(['a1']);
    expect(t.summaries.get('a1')!.budget?.regate).toBeUndefined();

    const m = setup();
    m.add('a2', AUTOPILOT);
    m.tokens.set('a2', 2_100_000);
    m.svc.noteTurnEnded('a2');
    m.set('a2', 'ready-for-review');
    m.svc.noteContinue('a2');
    m.set('a2', 'running');
    m.set('a2', 'ready-for-review');
    expect(m.gateRestarted).toEqual([]);
  });

  it('under budget: spend is recorded, nothing is paused or stopped', async () => {
    const t = setup();
    t.add('a1', AUTOPILOT);
    t.tokens.set('a1', 1_000_000);
    t.svc.noteTurnEnded('a1');
    t.set('a1', 'ready-for-review');
    await t.flush();
    expect(t.paused).toEqual([]);
    expect(t.gateStopped).toEqual([]);
    expect(t.summaries.get('a1')!.budget).toMatchObject({ tokens: 1_000_000, budgets: 1 });
  });

  it('a card that goes over as its turn ends in an error stays held until the person continues it, and a turn while held pauses it again with no new hit', async () => {
    const t = setup();
    t.add('a1', AUTOPILOT);
    t.tokens.set('a1', 2_100_000);
    t.svc.noteTurnEnded('a1');
    // The CLI exits with an error right after the result: no pause (nothing runs), but the hold stays.
    t.set('a1', 'error');
    expect(t.paused).toEqual([]);
    expect(t.summaries.get('a1')!.budget?.over?.kind).toBe('tokens');
    expect(t.hits).toHaveLength(1);
    // Something went around the hold and the agent ran a turn: paused again once it ends, no second hit.
    t.set('a1', 'running');
    t.tokens.set('a1', 2_500_000);
    t.svc.noteTurnEnded('a1');
    t.set('a1', 'has-question');
    expect(t.paused).toEqual(['a1']);
    expect(t.hits).toHaveLength(1);
    // The person's Continue clears the hold and gives a budget from where it stands (2.5M + 2M).
    t.svc.noteContinue('a1');
    expect(t.summaries.get('a1')!.budget?.over).toBeUndefined();
    expect(t.summaries.get('a1')!.budget?.maxTokens).toBe(4_500_000);
  });

  it('a pause that fails is logged, not thrown', async () => {
    const t = setup();
    const warn = vi.fn();
    const svc = new CardBudgetService({
      agents: {
        get: () => ({ id: 'z', status: 'ready-for-review' }) as AgentSummary,
        spec: () => AUTOPILOT as unknown as AgentSpec,
        setBudget: () => undefined,
        pause: () => Promise.reject(new Error('gone')),
      },
      cardTokens: () => 9_000_000,
      settings: () => ({ maxTokens: 2_000_000, maxHours: 3, budgetHandStarted: false }),
      stopGate: () => undefined,
      log: { warn },
    });
    svc.noteTurnEnded('z');
    await t.flush();
    await t.flush();
    expect(warn).toHaveBeenCalled();
  });
});
