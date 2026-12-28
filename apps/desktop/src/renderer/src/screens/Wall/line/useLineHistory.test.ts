// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, LineRun, OideBridge, Scope } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { lineAgents, lineLanded } from '../../../lib/mock/wall';
import { useAgents } from '../../../stores/agents';
import { landedPace, lineSentence, readyWait, usualText, usualTimes } from './lineTimes';
import { RELOAD_DEBOUNCE_MS, useLineHistory, useLineHistoryLoader } from './useLineHistory';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOON = new Date(2026, 11, 27, 12).getTime();
const YESTERDAY = NOON - 13 * HOUR;

type Listed = { projectId?: string; limit: number; cursor?: { at: number; id: string } };

/** What main holds: archived agents newest first, in pages of `pageSize`. */
let store: AgentSummary[] = [];
let runs: LineRun[] = [];
let pageSize = 200;
let failing = new Set<string>();
const listeners = new Map<string, (payload: never) => void>();
const invoke = vi.fn(async (command: string, input?: unknown): Promise<unknown> => {
  if (failing.has(command)) throw new Error(`[internal] ${command}`);
  if (command === 'autopilot.runs') return { runs };
  if (command !== 'agents.listArchived') throw new Error(`[not_implemented] ${command}`);
  const { projectId, cursor } = input as Listed;
  const all = store.filter((a) => !projectId || a.projectId === projectId).sort((a, b) => b.archived!.at - a.archived!.at);
  const start = cursor ? all.findIndex((a) => a.id === cursor.id) + 1 : 0;
  const items = all.slice(start, start + pageSize);
  const last = items.at(-1);
  return { items, total: all.length, ...(last && start + pageSize < all.length ? { nextCursor: { at: last.archived!.at, id: last.id } } : {}) };
});
const on = (event: string, fn: (payload: never) => void) => {
  listeners.set(event, fn);
  return () => void listeners.delete(event);
};
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: on as unknown as OideBridge['on'], platform: 'win32' });

const [sample] = lineLanded(NOON);
const archived = (id: string, at: number, more: { reason?: NonNullable<AgentSummary['archived']>['reason']; projectId?: string } = {}): AgentSummary => ({
  ...sample!,
  id,
  title: id,
  projectId: more.projectId ?? 'oide',
  archived: { at, reason: more.reason ?? 'merged', worktreeRemoved: true },
});
const calls = (command: string) => invoke.mock.calls.filter(([c]) => c === command).map(([, input]) => input);
const emit = (event: string, payload: unknown) => act(async () => listeners.get(event)!(payload as never));
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const landed = () => useLineHistory.getState().landed?.map((a) => a.id);
const open = async (scope: Scope = 'all') => {
  const hook = renderHook((p: { scope: Scope }) => useLineHistoryLoader(p.scope), { initialProps: { scope } });
  await wait(0);
  return hook;
};
const setAgents = (agents: AgentSummary[]) => useAgents.setState({ byId: Object.fromEntries(agents.map((a) => [a.id, a])), order: agents.map((a) => a.id), loaded: true });

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  vi.clearAllMocks();
  store = [];
  runs = [];
  pageSize = 200;
  failing = new Set();
  setAgents([]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('what landed today', () => {
  it('holds only what merged since midnight, newest first', async () => {
    store = [
      archived('early', NOON - 12 * HOUR),
      archived('discarded', NOON - 2 * HOUR, { reason: 'discarded' }),
      archived('by hand', NOON - 3 * HOUR, { reason: 'archived-by-user' }),
      archived('late', NOON - HOUR),
      archived('yesterday', YESTERDAY),
    ];
    await open();
    expect(landed()).toEqual(['late', 'early']);
  });

  it('follows the pages until they pass midnight, and no further', async () => {
    pageSize = 2;
    store = [1, 2, 3, 4, 5].map((h) => archived(`today-${h}`, NOON - h * HOUR));
    store.push(...[0, 1, 2, 3, 4].map((h) => archived(`old-${h}`, YESTERDAY - h * HOUR)));
    await open();
    expect(landed()).toEqual(['today-1', 'today-2', 'today-3', 'today-4', 'today-5']);
    expect(calls('agents.listArchived')).toHaveLength(3);
  });

  it('asks for the project in scope, and reads again when the scope changes', async () => {
    store = [archived('mine', NOON - HOUR), archived('other', NOON - 2 * HOUR, { projectId: 'billing-api' })];
    const { rerender } = await open('oide');
    expect(landed()).toEqual(['mine']);
    expect(calls('autopilot.runs')).toEqual([{ range: '7d', startedBy: 'any', projectId: 'oide' }]);
    rerender({ scope: 'all' });
    await wait(RELOAD_DEBOUNCE_MS);
    expect(landed()).toEqual(['mine', 'other']);
    expect(calls('autopilot.runs')[1]).toEqual({ range: '7d', startedBy: 'any' });
  });

  it('adds an agent archived while the view is open, with one read for several', async () => {
    await open('oide');
    expect(landed()).toEqual([]);
    store = [archived('a', NOON), archived('b', NOON + 1)];
    await emit('agents.archived', store[0]);
    await wait(RELOAD_DEBOUNCE_MS / 2);
    await emit('agents.archived', store[1]);
    await emit('agents.archived', archived('elsewhere', NOON, { projectId: 'billing-api' }));
    await wait(RELOAD_DEBOUNCE_MS);
    expect(landed()).toEqual(['b', 'a']);
    expect(calls('agents.listArchived')).toHaveLength(2);
  });

  it('lets go of an agent that is unarchived or deleted', async () => {
    store = [archived('a', NOON - 1), archived('b', NOON - 2), archived('c', NOON - 3)];
    await open();
    await emit('agents.summary', { ...store[0], archived: undefined });
    await emit('agents.removed', { agentId: 'b' });
    expect(landed()).toEqual(['c']);
  });

  it('starts over at midnight', async () => {
    store = [archived('today', NOON - HOUR)];
    await open();
    await wait(11.9 * HOUR);
    expect(landed()).toEqual(['today']);
    await wait(0.2 * HOUR);
    expect(landed()).toEqual([]);
    expect(calls('agents.listArchived')).toHaveLength(2);
  });
});

describe('when it reads', () => {
  it('never again while nothing changes', async () => {
    setAgents(lineAgents());
    await open();
    await wait(6 * HOUR);
    // Activity on an agent is not a change to what the line reads.
    act(() => useAgents.getState().applySummary({ ...lineAgents()[0]!, activity: ['Reading a file'] }));
    await wait(HOUR);
    expect(invoke.mock.calls.map(([c]) => c)).toEqual(['agents.listArchived', 'autopilot.runs']);
  });

  it('once more when an agent finishes, because its wait begins', async () => {
    const [agent] = lineAgents();
    setAgents([{ ...agent!, status: 'running' }]);
    await open();
    act(() => useAgents.getState().applySummary({ ...agent!, status: 'ready-for-review' }));
    await wait(HOUR);
    expect(calls('autopilot.runs')).toHaveLength(2);
  });

  it('not after the view closed, which also drops the numbers', async () => {
    store = [archived('a', NOON - 1)];
    const { unmount } = await open();
    await emit('agents.archived', store[0]);
    unmount();
    await wait(HOUR);
    expect(calls('agents.listArchived')).toHaveLength(1);
    expect(landed()).toBeUndefined();
  });

  it('one failed read leaves only its own part out', async () => {
    store = [archived('a', NOON - 1)];
    failing.add('autopilot.runs');
    await open();
    expect(landed()).toEqual(['a']);
    expect(useLineHistory.getState().runs).toBeNull();
  });
});

type Step = [node: LineRun['steps'][number]['node'], minutes?: number];
/** A run whose steps end now; an open run is still in its last one. */
function run(agentId: string, outcome: LineRun['outcome'], steps: Step[], more: Partial<LineRun> = {}): LineRun {
  let at = NOON - steps.reduce((sum, [, m = 0]) => sum + m, 0) * MIN;
  return {
    agentId,
    projectId: 'oide',
    title: agentId,
    provider: 'claude',
    startedBy: 'hand',
    outcome,
    gate: 'verified',
    rounds: 0,
    sentBack: { checks: 0, review: 0, conflicts: 0, unknown: 0 },
    msByNode: {},
    steps: steps.map(([node, m]) => {
      const step = { node, kind: 'flow' as const, at, ...(m === undefined ? {} : { ms: m * MIN }) };
      at += (m ?? 0) * MIN;
      return step;
    }),
    ...more,
  };
}

describe('how long steps usually take', () => {
  it('adds up the stages a column covers, and takes the median of the runs', () => {
    const merged = (build: number, landing: number) => run('x', 'merged', [['setup', 2], ['build', build], ['checks', 4], ['review', 3], ['verified'], ['landing', landing], ['shipped']]);
    expect(usualTimes([merged(46, 6), merged(10, 1), merged(90, 50)])).toEqual({ working: 48 * MIN, checking: 7 * MIN, ready: 6 * MIN });
  });

  it('leaves out the step an open run is still in', () => {
    expect(usualTimes([run('x', 'open', [['build', 30], ['checks', 5]])])).toEqual({ working: 30 * MIN });
  });

  it('work submitted without a gate waits for the person, it is not in checks', () => {
    expect(usualTimes([run('x', 'merged', [['build', 30], ['checks', 12], ['landing', 0], ['shipped']], { gate: undefined })])).toEqual({ working: 30 * MIN, ready: 12 * MIN });
  });

  it('time after a failed gate is work, time after "needs a person" is waiting', () => {
    const steps: Step[] = [['build', 30], ['checks', 5], ['needs_you', 20], ['closed']];
    expect(usualTimes([run('x', 'discarded', steps, { gate: 'failed' })])).toEqual({ working: 50 * MIN, checking: 5 * MIN });
    expect(usualTimes([run('x', 'discarded', steps, { gate: 'needs_person' })])).toEqual({ working: 30 * MIN, checking: 5 * MIN, ready: 20 * MIN });
  });

  it('says so in a few words, with "now" only when work waits longer than usual', () => {
    expect(usualText('working', 48 * MIN)).toEqual({ text: 'Usually 48m each', late: false });
    expect(usualText('checking', 20_000)?.text).toBe('Usually under 1m each');
    expect(usualText('ready', 6 * MIN)).toEqual({ text: 'Usually 6m', late: false });
    expect(usualText('ready', 6 * MIN, 5 * MIN)).toEqual({ text: 'Usually 6m', late: false });
    expect(usualText('ready', 6 * MIN, 19 * MIN)).toEqual({ text: 'Usually 6m, now 19m', late: true });
    expect(usualText('ready', undefined, 19 * MIN)).toBeUndefined();
  });
});

describe('how long finished work waits', () => {
  const ready = lineAgents().find((a) => a.title === 'Local-only status fix')!;
  const working = lineAgents().find((a) => a.title === 'Apple Pay button')!;

  it('since the last step of its open run', () => {
    const waiting = run(ready.id, 'open', [['build', 30], ['checks', 5], ['landing', 19]]);
    expect(readyWait([ready, working], [waiting])).toEqual({ count: 1, since: NOON - 19 * MIN });
  });

  it('unknown without a run, or with one read before the agent finished', () => {
    const stale = [run(ready.id, 'open', [['build', 30]]), run(ready.id, 'open', [['build', 30], ['checks', 5]], { gate: undefined })];
    for (const list of [[], ...stale.map((r) => [r])]) expect(readyWait([ready], list)).toEqual({ count: 1, since: undefined });
  });

  it('the bar names merging as the slowest step only when the wait is longer than usual', () => {
    expect(lineSentence({ ready: 3, waitMs: 19 * MIN, usualMs: 6 * MIN })).toEqual({ slowest: true, text: 'Finished work has waited up to 19m for you.' });
    expect(lineSentence({ ready: 3, waitMs: 4 * MIN, usualMs: 6 * MIN })).toEqual({ slowest: false, text: 'Finished work has waited up to 4m for you.' });
    expect(lineSentence({ ready: 0, usualMs: 6 * MIN })).toEqual({ slowest: false, text: 'Nothing finished is waiting for you.' });
    expect(lineSentence({ ready: 3, usualMs: 6 * MIN })).toBeUndefined();
  });

  it('with nothing finished, the bar says how many agents need the person', () => {
    expect(lineSentence({ ready: 0, needs: 4 })).toEqual({ slowest: false, text: 'Nothing finished is waiting, but 4 agents need you.' });
    expect(lineSentence({ ready: 0, needs: 1 })?.text).toBe('Nothing finished is waiting, but 1 agent needs you.');
    expect(lineSentence({ ready: 0, needs: 0 })?.text).toBe('Nothing finished is waiting for you.');
    expect(lineSentence({ ready: 3, needs: 4, waitMs: 4 * MIN })?.text).toBe('Finished work has waited up to 4m for you.');
  });
});

it('the pace of landings needs three of them and an hour', () => {
  const at = (...minutes: number[]) => minutes.map((m) => NOON - m * MIN);
  expect(landedPace(at(5, 30, 45, 60, 80, 100, 110, 120), NOON)).toBe('4 an hour');
  expect(landedPace(at(5, 120), NOON)).toBeUndefined();
  expect(landedPace(at(1, 2, 3, 4), NOON)).toBeUndefined();
  expect(landedPace(at(5, 200, 600), NOON)).toBeUndefined();
});
