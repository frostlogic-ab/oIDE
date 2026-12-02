import { describe, expect, it } from 'vitest';
import { applyBoardOps, defaultBoard, Settings, type KanbanBoard } from '@oide/protocol';
import { settings as fxSettings } from '../../../lib/mock/fixtures';
import { readinessStations, readyCount, reviewingCli, type ReadinessInput, type Station } from './readiness';

let n = 0;
const newId = (p: string) => `${p}_${++n}`;

function boardWith(cards: Array<{ title: string; column?: string; body?: string }> = []): KanbanBoard {
  return applyBoardOps(
    defaultBoard(newId),
    cards.map((c) => ({ op: 'add_card' as const, title: c.title, column: c.column ?? 'Approved', ...(c.body ? { body: c.body } : {}) })),
    { author: 'user', newId },
  ).board;
}

/** Settings as a fresh install has them (checks on, reviewer off, landing and merge off). */
const fresh = (): Settings => Settings.parse({ ...fxSettings, agents: { ...fxSettings.agents, verification: undefined, landing: undefined, autopilot: undefined } });

const input = (over: Partial<ReadinessInput> = {}): ReadinessInput => ({
  board: boardWith(),
  project: { trusted: true },
  settings: fresh(),
  projectId: 'p1',
  checks: { checks: [], trusted: true, accepted: false, hash: 'h', exists: false, errors: [] },
  humanPaths: { builtIn: ['.oide/**', '.claude/**'], global: [], project: [], projectTrusted: true },
  pr: undefined,
  guard: undefined,
  ...over,
});

const byId = (stations: Station[], id: Station['id']) => stations.find((s) => s.id === id)!;

describe('readinessStations (autopilot.md › Setup)', () => {
  it('lists the nine stations in order', () => {
    expect(readinessStations(input()).map((s) => s.name)).toEqual(['Project', 'Board', 'Cards', 'Checks', 'Gate', 'Human paths', 'Landing', 'Merge', 'Limits']);
  });

  it('a new trusted project with a default board misses only its checks; landing and merge are off, not errors', () => {
    const s = readinessStations(input());
    expect(s.filter((x) => x.state === 'missing').map((x) => x.id)).toEqual(['checks']);
    expect(byId(s, 'checks').action).toEqual({ label: 'Declare checks…', do: { kind: 'checks' } });
    expect(byId(s, 'landing')).toMatchObject({ state: 'off', text: 'Off: you open pull requests by hand', action: { label: 'Turn on…' } });
    expect(byId(s, 'merge')).toMatchObject({ state: 'off', text: 'Off: you merge by hand' });
    expect(byId(s, 'gate')).toMatchObject({ state: 'ready', detail: 'Reviewer off: you review the work yourself' });
    expect(byId(s, 'board').text).toBe("Queue: Approved · Done: Shipped, Won't do");
    expect(readyCount(s)).toEqual({ ready: 8, total: 9 });
  });

  it('an untrusted project: Trust this project…, and the stations that need trust wait for it', () => {
    const s = readinessStations(input({ project: { trusted: false } }));
    expect(byId(s, 'project')).toMatchObject({ state: 'missing', action: { label: 'Trust this project…', do: { kind: 'trust' } } });
    expect(byId(s, 'checks').state).toBe('waiting');
  });

  it('Board: a missing queue or done role opens Set roles…; Cards then waits', () => {
    const b = boardWith();
    const s = readinessStations(input({ board: { ...b, roles: { done: [] } } }));
    expect(byId(s, 'board')).toMatchObject({ state: 'missing', text: 'No Queue and no Done column', action: { do: { kind: 'roles' } } });
    expect(byId(s, 'cards').state).toBe('waiting');
  });

  it('Cards: counts queued cards without acceptance criteria and opens the first one', () => {
    const b = boardWith([
      { title: 'Has criteria', body: '## Acceptance criteria\n\n- [ ] it works' },
      { title: 'No criteria', body: 'Just words.' },
      { title: 'Also none' },
      { title: 'Not queued', column: 'Proposed' },
    ]);
    const s = readinessStations(input({ board: b }));
    const first = b.cards.find((c) => c.title === 'No criteria')!;
    expect(byId(s, 'cards')).toMatchObject({ state: 'missing', text: '2 of 3 cards in Approved have no acceptance criteria', action: { label: 'Open the first one', do: { kind: 'card', cardId: first.id } } });
  });

  it('Checks: declared but not accepted offers Accept with the hash main showed', () => {
    const s = readinessStations(input({ checks: { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: false, hash: 'abc', exists: true, errors: [] } }));
    expect(byId(s, 'checks')).toMatchObject({ state: 'missing', text: '1 check declared, not accepted on this computer', action: { label: 'Accept', do: { kind: 'accept-checks', hash: 'abc' } } });
    const ok = readinessStations(input({ checks: { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: true, hash: 'abc', exists: true, errors: [] } }));
    expect(byId(ok, 'checks')).toMatchObject({ state: 'ready', text: '1 check accepted: Tests' });
  });

  it('Gate: checks off is missing; the reviewer line names the CLI that would review', () => {
    const st = fresh();
    st.agents.verification.checks = false;
    expect(byId(readinessStations(input({ settings: st })), 'gate')).toMatchObject({ state: 'missing', action: { label: 'Open Verify work before review' } });
    st.agents.verification.checks = true;
    st.agents.verification.reviewer = true;
    expect(byId(readinessStations(input({ settings: st })), 'gate').detail).toBe('Reviewer: Antigravity');
  });

  it('Human paths: built-ins, the global list and the project list, counted', () => {
    const s = readinessStations(input({ humanPaths: { builtIn: ['a', 'b', 'c'], global: ['x'], project: ['y', 'z'], projectTrusted: true } }));
    expect(byId(s, 'human-paths')).toMatchObject({ state: 'ready', text: '3 built in · 1 for every project · 2 in this project', action: { label: 'Edit…' } });
  });

  it('Landing on: ready with gh and a remote, missing with the reason main gave', () => {
    const st = fresh();
    st.agents.landing.openPr = 'verified';
    expect(byId(readinessStations(input({ settings: st, pr: { available: true } })), 'landing').state).toBe('ready');
    expect(byId(readinessStations(input({ settings: st, pr: { available: false, reason: 'This project has no git remote.' } })), 'landing')).toMatchObject({ state: 'missing', text: 'Idle: This project has no git remote.' });
    expect(byId(readinessStations(input({ settings: st, pr: undefined })), 'landing').state).toBe('loading');
  });

  it('Merge on: needs Landing, then a protected base branch', () => {
    const st = fresh();
    st.agents.landing.autoMerge = { p1: { on: true, method: 'squash', withoutRequiredChecks: false } };
    expect(byId(readinessStations(input({ settings: st })), 'merge')).toMatchObject({ state: 'missing', action: { do: { kind: 'landing' } } });
    st.agents.landing.openPr = 'verified';
    const base = { requiredChecks: 2, requiredReviews: 0, checkedAt: 0 };
    expect(byId(readinessStations(input({ settings: st, pr: { available: true }, guard: { bases: [{ base: 'main', state: 'protected', ...base }] } })), 'merge')).toMatchObject({ state: 'ready', text: 'Auto-merge on · main protected' });
    expect(byId(readinessStations(input({ settings: st, pr: { available: true }, guard: { bases: [{ base: 'main', state: 'unprotected', ...base, requiredChecks: 0 }] } })), 'merge')).toMatchObject({
      state: 'missing',
      text: 'main has no required checks, so oIDE does not ask GitHub to merge.',
    });
  });

  it('Limits: the three numbers from Settings › Agents › Autopilot', () => {
    expect(byId(readinessStations(input()), 'limits')).toMatchObject({ state: 'ready', text: 'Holds at 80% plan usage · 20 starts a day · 5 agents waiting for you', action: { do: { kind: 'limits' } } });
  });
});

describe('reviewingCli', () => {
  it('mirrors the Reviewer setting', () => {
    expect(reviewingCli('other', 'claude')).toBe('antigravity');
    expect(reviewingCli('other', 'codex')).toBe('claude');
    expect(reviewingCli('same', 'codex')).toBe('codex');
    expect(reviewingCli('same', 'antigravity')).toBe('antigravity');
    expect(reviewingCli('claude', 'antigravity')).toBe('claude');
    expect(reviewingCli('codex', 'claude')).toBe('codex');
  });

  it('follows the preference order for Another CLI, skipping the builder', () => {
    expect(reviewingCli('other', 'claude', ['codex', 'claude', 'antigravity'])).toBe('codex');
    expect(reviewingCli('other', 'codex', ['codex', 'antigravity'])).toBe('antigravity');
  });
});
