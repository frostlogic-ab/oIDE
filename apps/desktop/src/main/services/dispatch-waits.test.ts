import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { DispatchWaitReason, type FlowDispatch } from '@oide/protocol';
import { DISPATCH_WAITS_KV_KEY, DispatchWaits, dispatchWaitReason, waitedMost } from './dispatch-waits.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = 1_000_000_000;

/** A `ui_state` that outlives the service (a restart is a new DispatchWaits on it), and counts its writes. */
function store() {
  const docs = new Map<string, unknown>();
  const s = {
    docs,
    writes: 0,
    kv: {
      get: <T>(key: string, schema?: z.ZodType<T>): T | undefined => {
        const v = docs.get(key);
        const p = schema?.safeParse(structuredClone(v));
        return p ? (p.success ? p.data : undefined) : (v as T | undefined);
      },
      set: (key: string, value: unknown) => {
        s.writes++;
        docs.set(key, structuredClone(value));
      },
    },
    saved: () => docs.get(DISPATCH_WAITS_KV_KEY) as { at?: number; boards: Record<string, { cards: Record<string, { reason: string }> }> } | undefined,
  };
  return s;
}

/** One dispatching pass at `at` on board b1, with its approved cards. */
function pass(w: DispatchWaits, at: number, cards: Record<string, { approvedAt: number; reason: DispatchWaitReason }>) {
  w.begin(at);
  w.update(new Map([['b1', new Map(Object.entries(cards))]]), at);
}

/** Passes every minute from `from` to `to`, all finding the same reason (the safety net). */
function every(w: DispatchWaits, from: number, to: number, reason: DispatchWaitReason, approvedAt = T0) {
  for (let t = from; t <= to; t += MIN) pass(w, t, { c1: { approvedAt, reason } });
}

const total = (d: FlowDispatch) => Object.values(d.ms).reduce((n, ms) => n + ms, 0);

/** A ledger whose board b1 went on, and had an evaluation, just before T0. */
function running(s = store()) {
  const w = new DispatchWaits(s.kv);
  w.switchedOn('b1', T0 - MIN);
  pass(w, T0 - MIN, {});
  return w;
}

describe('DispatchWaits (autopilot.md › Why a card waited)', () => {
  it('blocked, then paused, then no slot: three separate times that add up to approval → start', () => {
    const w = running();
    every(w, T0 + 200, T0 + 200 + 9 * MIN, 'blocked');
    every(w, T0 + 10 * MIN, T0 + 14 * MIN, 'paused');
    every(w, T0 + 15 * MIN, T0 + 17 * MIN, 'no_slot');
    const start = T0 + 17 * MIN + 30_000;
    w.begin(start);
    const d = w.take('b1', 'c1', T0, start);
    expect(d).toEqual({ ms: { blocked: 10 * MIN, paused: 5 * MIN, no_slot: 2.5 * MIN } });
    expect(total(d)).toBe(start - T0);
    expect(waitedMost(d)).toBe('blocked');
  });

  it('a restart after 3 hours adds 3 hours of closed, and the wait goes on', () => {
    const s = store();
    const w = running(s);
    every(w, T0, T0 + 10 * MIN, 'no_slot');
    const again = new DispatchWaits(s.kv);
    const back = T0 + 10 * MIN + 3 * HOUR;
    every(again, back, back + 2 * MIN, 'no_slot');
    const d = again.take('b1', 'c1', T0, back + 2 * MIN);
    expect(d).toEqual({ ms: { no_slot: 12 * MIN, closed: 3 * HOUR } });
  });

  it('a restart counts as closed however short it was; so does a card started by the first evaluation after it', () => {
    const s = store();
    every(running(s), T0, T0 + MIN, 'paused');
    const w = new DispatchWaits(s.kv);
    w.begin(T0 + 3 * MIN);
    expect(w.take('b1', 'c1', T0, T0 + 3 * MIN)).toEqual({ ms: { paused: MIN, closed: 2 * MIN } });
  });

  it('a gap of more than 5 minutes between evaluations is closed (the computer slept); 5 minutes is not', () => {
    const w = running();
    pass(w, T0, { c1: { approvedAt: T0, reason: 'no_slot' } });
    pass(w, T0 + 5 * MIN, { c1: { approvedAt: T0, reason: 'no_slot' } });
    const woke = T0 + 5 * MIN + HOUR;
    // Approved with the lid half closed: seen only once it woke.
    pass(w, woke, { c1: { approvedAt: T0, reason: 'no_slot' }, c2: { approvedAt: T0 + 6 * MIN, reason: 'no_slot' } });
    expect(w.take('b1', 'c1', T0, woke)).toEqual({ ms: { no_slot: 5 * MIN, closed: HOUR } });
    expect(w.take('b1', 'c2', T0 + 6 * MIN, woke)).toEqual({ ms: { closed: HOUR - MIN } });
  });

  it('switching the board off and on adds off, also while oIDE was closed', () => {
    const s = store();
    const w = running(s);
    every(w, T0, T0 + 2 * MIN, 'no_slot');
    w.switchedOff('b1', T0 + 3 * MIN);
    expect(s.saved()!.boards.b1!.cards.c1!.reason).toBe('off');
    const again = new DispatchWaits(s.kv);
    again.begin(T0 + HOUR); // no board on: nothing to update
    again.update(new Map(), T0 + HOUR);
    const on = T0 + HOUR + MIN;
    again.switchedOn('b1', on);
    every(again, on, on + 4 * MIN, 'no_slot');
    const d = again.take('b1', 'c1', T0, on + 4 * MIN);
    expect(d).toEqual({ ms: { no_slot: 7 * MIN, off: on - (T0 + 3 * MIN) } });
    expect(total(d)).toBe(on + 4 * MIN - T0);
  });

  it('switched off right after the computer woke: the sleep is closed, not the last reason', () => {
    const w = running();
    pass(w, T0, { c1: { approvedAt: T0, reason: 'no_slot' } });
    w.switchedOff('b1', T0 + HOUR);
    w.switchedOn('b1', T0 + 2 * HOUR);
    pass(w, T0 + 2 * HOUR, { c1: { approvedAt: T0, reason: 'no_slot' } });
    expect(w.take('b1', 'c1', T0, T0 + 2 * HOUR)).toEqual({ ms: { closed: HOUR, off: HOUR } });
  });

  it('approved before its board was switched on: approval → switch-on is off', () => {
    const w = new DispatchWaits(store().kv);
    w.switchedOn('b1', T0 + HOUR);
    pass(w, T0 + HOUR, { c1: { approvedAt: T0, reason: 'usage_ceiling' } });
    expect(w.take('b1', 'c1', T0, T0 + HOUR + MIN)).toEqual({ ms: { off: HOUR, usage_ceiling: MIN } });
  });

  it('a new approval starts from zero', () => {
    const w = running();
    every(w, T0, T0 + 4 * MIN, 'blocked');
    const approvedAt = T0 + 5 * MIN;
    every(w, approvedAt, approvedAt + MIN, 'no_slot', approvedAt);
    expect(w.take('b1', 'c1', approvedAt, approvedAt + 2 * MIN)).toEqual({ ms: { no_slot: 2 * MIN } });
  });

  it('with no ledger yet (the first run of this version), a wait on a board that was on already counts from now', () => {
    const w = new DispatchWaits(store().kv);
    pass(w, T0 + HOUR, { c1: { approvedAt: T0, reason: 'paused' } });
    expect(w.take('b1', 'c1', T0, T0 + HOUR + MIN)).toEqual({ ms: { paused: MIN } });
  });

  it('entries go with the card (out of the queue, no longer approved) and with the board', () => {
    const s = store();
    const w = running(s);
    pass(w, T0, { c1: { approvedAt: T0, reason: 'no_slot' }, c2: { approvedAt: T0, reason: 'no_slot' } });
    pass(w, T0 + MIN, { c2: { approvedAt: T0, reason: 'no_slot' } });
    expect(Object.keys(s.saved()!.boards.b1!.cards)).toEqual(['c2']);
    w.forget('b1', T0 + MIN);
    expect(s.saved()!.boards).toEqual({});
  });

  it('writes once per evaluation, whatever changed in it, and nothing while no board is on', () => {
    const s = store();
    const w = running(s);
    const before = s.writes;
    w.begin(T0);
    w.take('b1', 'c0', T0, T0);
    w.update(new Map([['b1', new Map([['c1', { approvedAt: T0, reason: 'paused' as const }], ['c2', { approvedAt: T0, reason: 'blocked' as const }]])]]), T0);
    expect(s.writes).toBe(before + 1);
    w.begin(T0 + MIN);
    w.update(new Map(), T0 + MIN);
    expect(s.writes).toBe(before + 1);
  });

  it('a saved ledger this build cannot read starts empty', () => {
    const s = store();
    s.docs.set(DISPATCH_WAITS_KV_KEY, { at: T0, boards: { b1: { cards: { c1: { approvedAt: T0, reason: 'teleporting', since: T0, ms: {} } } } } });
    const w = new DispatchWaits(s.kv);
    pass(w, T0 + MIN, { c1: { approvedAt: T0 + MIN, reason: 'no_slot' } });
    expect(w.take('b1', 'c1', T0 + MIN, T0 + 2 * MIN)).toEqual({ ms: { no_slot: MIN } });
  });
});

describe('dispatchWaitReason: one reason, the first that applies', () => {
  const card = { blocked: false };

  it('a card both blocked and paused counts as blocked', () => {
    expect(dispatchWaitReason({ blocked: true }, { paused: true, holding: 'paused' })).toBe('blocked');
    expect(dispatchWaitReason({ blocked: true, triage: 'triaging' }, { paused: false, holding: 'triaging' })).toBe('blocked');
    expect(dispatchWaitReason({ blocked: true }, { paused: false, holding: 'untrusted' })).toBe('blocked');
  });

  it('then untrusted or paused, then triage, then the board', () => {
    expect(dispatchWaitReason({ blocked: false, triage: 'needs_person' }, { paused: false, holding: 'untrusted' })).toBe('untrusted');
    expect(dispatchWaitReason({ blocked: false, triage: 'triaging' }, { paused: true, holding: 'paused' })).toBe('paused');
    expect(dispatchWaitReason({ blocked: false, triage: 'needs_person' }, { paused: false, holding: 'daily_cap' })).toBe('needs_person');
    expect(dispatchWaitReason({ blocked: false, triage: 'triaging' }, { paused: false, holding: 'daily_cap' })).toBe('triaging');
    expect(dispatchWaitReason({ blocked: false, triage: 'triaging' }, { paused: false, holding: 'daily_cap', triageHold: 'rate_limited' })).toBe('rate_limited');
    expect(dispatchWaitReason(card, { paused: false, holding: 'daily_cap', triageHold: 'rate_limited' })).toBe('daily_cap');
  });

  it('no_slot when nothing holds and another card went first; main_failing while only the fixer of main may start', () => {
    expect(dispatchWaitReason(card, { paused: false })).toBe('no_slot');
    expect(dispatchWaitReason(card, { paused: false, holding: 'nothing_eligible' })).toBe('no_slot');
    expect(dispatchWaitReason(card, { paused: false, mainFailing: true })).toBe('main_failing');
  });

  it('is never nothing_eligible', () => {
    expect(DispatchWaitReason.safeParse('nothing_eligible').success).toBe(false);
  });
});

describe('longWaits: the cards that have waited too long (autopilot.md › Cards that wait too long)', () => {
  const H4 = 4 * HOUR;
  const ids = (w: DispatchWaits, at: number) => [...w.longWaits('b1', at, H4).keys()];

  it('leaves out the time a card was blocked, and counts the time oIDE was closed', () => {
    const s = store();
    const w = running(s);
    every(w, T0, T0 + 2 * HOUR, 'blocked');
    every(w, T0 + 2 * HOUR + MIN, T0 + 3 * HOUR, 'paused');
    // Closed for 3 hours: with the 59 minutes paused, 1 minute short of 4 hours.
    const back = new DispatchWaits(s.kv);
    pass(back, T0 + 6 * HOUR, { c1: { approvedAt: T0, reason: 'no_slot' } });
    expect(ids(back, T0 + 6 * HOUR)).toEqual([]);
    expect(back.longWaits('b1', T0 + 6 * HOUR + MIN, H4)).toEqual(new Map([['c1', { approvedAt: T0, reason: 'no_slot' }]]));
  });

  it('a blocked card counts from when it was last blocked, the time oIDE was closed meanwhile included', () => {
    const s = store();
    const w = running(s);
    every(w, T0, T0 + 3 * HOUR, 'paused');
    pass(w, T0 + 3 * HOUR + MIN, { c1: { approvedAt: T0, reason: 'blocked' } });
    const back = new DispatchWaits(s.kv);
    pass(back, T0 + 6 * HOUR, { c1: { approvedAt: T0, reason: 'blocked' } });
    expect(ids(back, T0 + 7 * HOUR)).toEqual([]);
    expect(ids(back, T0 + 7 * HOUR + MIN)).toEqual(['c1']);
  });

  it('a board that is off is listed until it was warned about, again once it was on and off anew, and never without its cards', () => {
    const s = store();
    const w = running(s);
    every(w, T0, T0 + HOUR, 'paused');
    expect(w.offWithLongWaits(['b1'], T0 + 9 * HOUR, H4)).toEqual([]);
    w.switchedOff('b1', T0 + HOUR);
    expect(w.offWithLongWaits([], T0 + H4 - MIN, H4)).toEqual([]);
    expect(w.offWithLongWaits([], T0 + H4, H4)).toEqual(['b1']);
    w.warnedOff('b1', T0 + H4);
    expect(new DispatchWaits(s.kv).offWithLongWaits([], T0 + 9 * HOUR, H4)).toEqual([]);
    w.switchedOn('b1', T0 + 5 * HOUR);
    w.switchedOff('b1', T0 + 5 * HOUR + MIN);
    expect(w.offWithLongWaits([], T0 + 9 * HOUR, H4)).toEqual(['b1']);
    // The card left the queue (or was approved anew): its entry goes.
    w.keep('b1', new Map([['c1', { approvedAt: T0 + MIN }]]), T0 + 9 * HOUR);
    expect(w.offWithLongWaits([], T0 + 9 * HOUR, H4)).toEqual([]);
  });
});
