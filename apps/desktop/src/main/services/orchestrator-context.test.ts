import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decideRenewal, OrchestratorContext, RENEWAL, type RenewalDecision, type RenewalFacts, type RenewalHistory, type RenewalHold } from './orchestrator-context.js';

const MIN = 60_000;
const NOW = 1_000 * MIN;
const ago = (minutes: number) => NOW - minutes * MIN;

describe('decideRenewal', () => {
  /** A session that started at 30,000 tokens and has been quiet for 10 minutes. */
  const decide = (f: Partial<RenewalFacts>, h: Partial<RenewalHistory> = {}) =>
    decideRenewal({ used: 50_000, start: 30_000, activeAt: ago(10), personAt: ago(10), holds: [], ...f }, { failedAt: [], ...h }, NOW);

  it.each<[string, Partial<RenewalFacts>, Partial<RenewalHistory>, RenewalDecision]>([
    // Too large.
    ['above 100,000 and quiet for 2 minutes', { used: 100_001, personAt: ago(2) }, {}, { renew: 'large' }],
    ['above 100,000, nothing from the person since oIDE started', { used: 100_001, personAt: undefined, activeAt: ago(0) }, {}, { renew: 'large' }],
    ['above 100,000, the person spoke a minute ago: at 2 minutes', { used: 149_000, personAt: ago(1) }, {}, { at: NOW + MIN }],
    ['exactly 100,000: cold only', { used: 100_000 }, {}, { at: NOW + 50 * MIN }],
    ['exactly 150,000: still waits for quiet', { used: 150_000, personAt: ago(0) }, {}, { at: NOW + 2 * MIN }],
    ['above 150,000: at once, though the person just spoke', { used: 150_001, personAt: ago(0), activeAt: ago(0) }, {}, { renew: 'large' }],
    // Cold.
    ['idle for an hour, 20,000 above the start', { used: 50_000, activeAt: ago(60) }, {}, { renew: 'cold' }],
    ['idle for 59 minutes', { used: 50_000, activeAt: ago(59) }, {}, { at: NOW + MIN }],
    ['idle for an hour, grown by less than 20,000', { used: 49_999, activeAt: ago(60) }, {}, 'keep'],
    ['idle for a day and large: one reason, large', { used: 120_000, activeAt: ago(1_440), personAt: ago(1_440) }, {}, { renew: 'large' }],
    // Against the start size.
    ['a base above 100,000 that has not grown', { used: 125_000, start: 120_000 }, {}, 'keep'],
    ['a base above 150,000 that has not grown, idle for a day', { used: 175_000, start: 160_000, activeAt: ago(1_440) }, {}, 'keep'],
    ['a base above 100,000 that grew', { used: 145_000, start: 120_000 }, {}, { renew: 'large' }],
    ['a start size oIDE does not know', { used: 274_600, start: undefined }, {}, { renew: 'large' }],
    ['nothing read yet: a new session before its first message', { used: 0, start: undefined, activeAt: ago(1_440) }, {}, 'keep'],
    // Another topic.
    ['a new topic, 30,000 above the start when its turn ended: at once', { used: 60_000, topicUsed: 60_000, personAt: ago(0), activeAt: ago(0) }, {}, { renew: 'topic' }],
    ['a new topic, just below that', { used: 59_999, topicUsed: 59_999 }, {}, { at: NOW + 50 * MIN }],
    ['a new topic that began below it and grew since', { used: 90_000, topicUsed: 40_000 }, {}, { at: NOW + 50 * MIN }],
    ['no new topic, or its turn still runs', { used: 60_000 }, {}, { at: NOW + 50 * MIN }],
    ['a new topic above 100,000: topic', { used: 110_000, topicUsed: 110_000, personAt: ago(0) }, {}, { renew: 'topic' }],
    ['a new topic above 150,000: large', { used: 150_001, topicUsed: 150_001 }, {}, { renew: 'large' }],
    ['a new topic, renewed 9 minutes ago', { used: 60_000, topicUsed: 60_000 }, { renewedAt: ago(9) }, { at: NOW + MIN }],
    ['a new topic, failed just now', { used: 60_000, topicUsed: 60_000 }, { failedAt: [ago(0)] }, { at: NOW + 5 * MIN }],
    // Never twice within 10 minutes, except above 150,000.
    ['renewed 9 minutes ago', { used: 110_000 }, { renewedAt: ago(9) }, { at: NOW + MIN }],
    ['renewed 10 minutes ago', { used: 110_000 }, { renewedAt: ago(10) }, { renew: 'large' }],
    ['renewed a minute ago, above 150,000', { used: 160_000 }, { renewedAt: ago(1) }, { renew: 'large' }],
    // Refused or failed.
    ['failed just now', { used: 110_000 }, { failedAt: [ago(0)] }, { at: NOW + 5 * MIN }],
    ['failed 5 minutes ago', { used: 110_000 }, { failedAt: [ago(5)] }, { renew: 'large' }],
    ['failed 3 times within the hour', { used: 110_000 }, { failedAt: [ago(40), ago(30), ago(20)] }, { at: NOW + 20 * MIN }],
    ['failed 3 times within the hour, above 150,000', { used: 274_600 }, { failedAt: [ago(40), ago(30), ago(20)] }, { at: NOW + 20 * MIN }],
    ['the first of 3 failures is an hour old', { used: 110_000 }, { failedAt: [ago(60), ago(30), ago(20)] }, { renew: 'large' }],
  ])('%s', (_name, facts, history, expected) => {
    expect(decide(facts, history)).toEqual(expected);
  });

  it.each<RenewalHold>(['not-idle', 'turn', 'words', 'prompt', 'countdown', 'drive', 'background', 'talking'])('never while: %s, large, cold or a new topic', (hold) => {
    expect(decide({ used: 60_000, topicUsed: 60_000, holds: [hold] })).toBe('keep');
    expect(decide({ used: 274_600, holds: [hold] })).toBe('keep');
    expect(decide({ used: 60_000, activeAt: ago(600), holds: [hold] })).toBe('keep');
  });
});

describe('OrchestratorContext, with a fake clock', () => {
  beforeEach(() => void vi.useFakeTimers({ now: NOW }));
  afterEach(() => void vi.useRealTimers());

  function setup(facts: Partial<RenewalFacts> = {}) {
    const f: RenewalFacts & { gone?: boolean } = { used: 40_000, start: 30_000, activeAt: NOW, personAt: NOW, holds: [], ...facts };
    const at: number[] = [];
    const calls: string[] = [];
    const tracked: unknown[] = [];
    const logged: string[] = [];
    let answer: () => Promise<{ renewed: true } | { renewed: false; reason: string; message: string }> = async () => {
      // A new session: its context is empty.
      Object.assign(f, { used: 0, start: undefined });
      return { renewed: true };
    };
    const context = new OrchestratorContext({
      facts: () => (f.gone ? undefined : f),
      renew: () => {
        at.push((Date.now() - NOW) / MIN);
        calls.push('renew');
        return answer();
      },
      over: () => void calls.push(`over, renewing: ${context.renewing}`),
      track: (p) => void tracked.push(p),
      log: (m, d) => void logged.push(`${m}: ${String(d)}`),
      now: () => Date.now(),
    });
    const set = (patch: Partial<typeof f>) => {
      Object.assign(f, patch);
      context.changed();
    };
    const minutes = (n: number) => vi.advanceTimersByTimeAsync(n * MIN);
    return { context, f, set, at, calls, tracked, logged, minutes, answer: (a: typeof answer) => void (answer = a) };
  }

  it('large: 2 minutes after the person, once; never inside the call that says something changed', async () => {
    const t = setup();
    t.set({ used: 160_000 });
    expect(t.calls).toEqual([]);
    t.set({ used: 110_000 });
    await t.minutes(1.9);
    expect(t.calls).toEqual([]);
    await t.minutes(0.1);
    expect(t.calls).toEqual(['renew', 'over, renewing: false']);
    expect(t.tracked).toEqual([{ reason: 'large', used: 110_000, ok: true }]);
    await t.minutes(600);
    expect(t.at).toEqual([2]);
    expect(t.logged).toEqual([]);
  });

  it('cold: after 60 minutes idle', async () => {
    const t = setup();
    t.set({ used: 50_000 });
    await t.minutes(59.9);
    expect(t.at).toEqual([]);
    await t.minutes(0.1);
    expect(t.at).toEqual([60]);
    expect(t.tracked).toEqual([{ reason: 'cold', used: 50_000, ok: true }]);
  });

  it('a new topic: renewed once its turn has ended, not before', async () => {
    const t = setup();
    t.set({ used: 70_000, holds: ['turn'] });
    await t.minutes(5);
    expect(t.at).toEqual([]);
    t.set({ holds: [], topicUsed: 70_000 });
    await t.minutes(0.1);
    expect(t.at).toEqual([5]);
    expect(t.tracked).toEqual([{ reason: 'topic', used: 70_000, ok: true }]);
  });

  it('a hold that ends without a word is seen within a minute', async () => {
    const t = setup();
    t.set({ used: 160_000, holds: ['countdown'] });
    await t.minutes(30);
    expect(t.at).toEqual([]);
    t.f.holds = [];
    await t.minutes(1);
    expect(t.at).toHaveLength(1);
  });

  it('a hold that comes before the timer fires stops it', async () => {
    const t = setup();
    t.set({ used: 160_000 });
    t.f.holds = ['words'];
    await t.minutes(0.5);
    expect(t.at).toEqual([]);
  });

  it('a new session as large as the old one is not renewed again', async () => {
    const t = setup();
    t.answer(async () => {
      Object.assign(t.f, { used: 165_000, start: 165_000 });
      return { renewed: true };
    });
    t.set({ used: 190_000, start: 165_000 });
    await t.minutes(600);
    expect(t.at).toEqual([0]);
  });

  it('refused or failed: tried again after 5 minutes, at most 3 times an hour, and logged', async () => {
    const t = setup();
    let n = 0;
    t.answer(async () => {
      if (n++ % 2) throw new Error('spawn ENOENT');
      return { renewed: false, reason: 'background', message: 'A command runs.' };
    });
    t.set({ used: 274_600 });
    await t.minutes(59);
    expect(t.at).toEqual([0, 5, 10]);
    await t.minutes(60);
    // An hour after each of the first three.
    expect(t.at).toEqual([0, 5, 10, 60, 65, 70]);
    expect(t.logged).toHaveLength(6);
    expect(t.logged[0]).toBe("the orchestrator's session was not renewed (large): background: A command runs.");
    expect(t.logged[2]).toContain('3 times within an hour, so it waits');
    expect(t.tracked).toEqual(Array.from({ length: 6 }, () => ({ reason: 'large', used: 274_600, ok: false })));
    // What waited goes out each time, renewed or not.
    expect(t.calls.filter((c) => c.startsWith('over'))).toHaveLength(6);
  });

  it('one at a time; nothing after quit, and no timer without an orchestrator', async () => {
    const t = setup();
    let done!: () => void;
    t.answer(() => new Promise((r) => (done = () => r({ renewed: true }))));
    t.set({ used: 160_000 });
    await t.minutes(0.1);
    expect(t.context.renewing).toBe(true);
    t.set({ used: 170_000 });
    await t.minutes(30);
    expect(t.at).toHaveLength(1);
    t.context.dispose();
    done();
    await t.minutes(30);
    expect(t.calls).toEqual(['renew']);

    const none = setup({ used: 160_000 });
    none.set({ gone: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('looks again every minute at least, so a timer that stood still while the computer slept does not matter', async () => {
    const t = setup();
    t.set({ used: 60_000 });
    await t.minutes(1);
    // Asleep for 8 hours: the clock moved, no timer ran.
    vi.setSystemTime(NOW + 480 * MIN);
    await t.minutes(RENEWAL.checkMs / MIN);
    expect(t.at).toHaveLength(1);
  });
});
