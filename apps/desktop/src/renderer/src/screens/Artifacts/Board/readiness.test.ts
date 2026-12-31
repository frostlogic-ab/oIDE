import { describe, expect, it } from 'vitest';
import { applyBoardOps, defaultBoard, reviewingCli, Settings, type KanbanBoard } from '@oide/protocol';
import { settings as fxSettings } from '../../../lib/mock/fixtures';
import { readinessStations, readyCount, type ReadinessInput, type Station } from './readiness';

let n = 0;
const NOW = 1_800_000_000_000;
/** Claude Code found, its default account signed in: the Accounts station is ready. */
const signedIn: NonNullable<ReadinessInput['pool']> = {
  usage: [{ accountId: 'default', label: 'Default', signedIn: 'yes', windows: [], tokensToday: 0 }],
  claude: { found: true, signedIn: 'yes', inTestedRange: true, features: {} },
  codex: null,
  antigravity: null,
  now: NOW,
};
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
  mainCi: { projectId: 'p1', branch: 'main', state: 'green', workflows: [{ name: 'CI', state: 'green' }], holding: false },
  pool: signedIn,
  ...over,
});

const byId = (stations: Station[], id: Station['id']) => stations.find((s) => s.id === id)!;

describe('readinessStations (autopilot.md › Setup)', () => {
  it('lists the eleven stations in order', () => {
    expect(readinessStations(input()).map((s) => s.name)).toEqual(['Project', 'Board', 'Cards', 'Checks', 'Gate', 'Human paths', 'Landing', 'Merge', 'Main CI', 'Accounts', 'Limits']);
  });

  it('a new trusted project with a default board misses only its checks; landing and merge are off, not errors', () => {
    const s = readinessStations(input());
    expect(s.filter((x) => x.state === 'missing').map((x) => x.id)).toEqual(['checks']);
    expect(byId(s, 'checks').action).toEqual({ label: 'Declare checks…', do: { kind: 'checks' } });
    expect(byId(s, 'landing')).toMatchObject({ state: 'off', text: 'Manual: you open pull requests or merge by hand', action: { label: 'Choose…', do: { kind: 'landing' } } });
    expect(byId(s, 'merge')).toMatchObject({ state: 'off', text: 'Off: you merge by hand' });
    expect(byId(s, 'gate')).toMatchObject({ state: 'ready', detail: 'Reviewer off: you review the work yourself' });
    expect(byId(s, 'board').text).toBe("Queue: Approved · Done: Shipped, Won't do");
    expect(readyCount(s)).toEqual({ ready: 10, total: 11 });
  });

  it('Project says how many worktrees are ready for the next agents, or that one is being prepared', () => {
    const detail = (ready: number, preparing: boolean) => byId(readinessStations(input({ readyWorktrees: { projectId: 'p1', ready, preparing } })), 'project').detail;
    expect([detail(2, false), detail(1, false), detail(0, true), detail(1, true), detail(0, false)]).toEqual(['2 worktrees ready', '1 worktree ready', 'Preparing a worktree…', '1 worktree ready · Preparing a worktree…', undefined]);
    expect(byId(readinessStations(input({ project: { trusted: false }, readyWorktrees: { projectId: 'p1', ready: 2, preparing: false } })), 'project').detail).toBeUndefined();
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

  describe('Checks: how a fresh worktree gets its dependencies, once the checks are accepted', () => {
    const accepted = (setup: NonNullable<ReadinessInput['checks']>['setup']) =>
      byId(readinessStations(input({ checks: { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: true, hash: 'abc', exists: true, errors: [], setup } })), 'checks');

    it('a declared .oide/setup: ready, naming the command', () => {
      expect(accepted({ kind: 'declared', command: 'make deps' })).toMatchObject({ state: 'ready', text: 'Setup: `make deps`', detail: '1 check accepted: Tests' });
      const long = accepted({ kind: 'declared', command: 'x'.repeat(500) });
      expect(long.text.length).toBeLessThan(140);
      expect(long.text.endsWith('…`')).toBe(true);
    });

    it('the lockfile install: ready, naming the line and the lockfile', () => {
      expect(accepted({ kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install --frozen-lockfile' })).toMatchObject({
        state: 'ready',
        text: 'Worktrees install with `pnpm install --frozen-lockfile` (from pnpm-lock.yaml)',
        detail: '1 check accepted: Tests',
      });
    });

    it('none: missing, with the place to set it', () => {
      for (const reason of ['no-lockfile', 'opted-out'] as const) {
        const s = accepted({ kind: 'none', reason });
        expect(s).toMatchObject({
          state: 'missing',
          text: 'No setup: checks run in worktrees without dependencies, so they may fail on main for no reason.',
          action: { label: 'Set a setup command…', do: { kind: 'setup' } },
        });
        expect(s.detail).toMatch(/set a setup command/i);
      }
      // Once the command is set, nothing is left to do.
      const set = accepted({ kind: 'declared', command: 'npm install' });
      expect(set.state).toBe('ready');
      expect(set.action).toBeUndefined();
      expect(accepted({ kind: 'none', reason: 'opted-out' }).detail).toContain('installDependencies');
    });

    it('with recorded setups: how long one typically takes, and warm worktrees suggested while they are off and it is slow', () => {
      const timed = (setupTypical: NonNullable<ReadinessInput['checks']>['setupTypical'], setup: NonNullable<ReadinessInput['checks']>['setup'] = { kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install' }) =>
        byId(readinessStations(input({ checks: { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: true, hash: 'abc', exists: true, errors: [], setup, setupTypical } })), 'checks');
      const slow = timed({ ms: 6 * 60_000, n: 3 });
      expect(slow).toMatchObject({ state: 'ready', text: 'Worktrees install with `pnpm install` (from pnpm-lock.yaml). Setup takes about 6 min per agent.', detail: '1 check accepted: Tests' });
      expect(slow.hint).toMatch(/^Warm worktrees/);
      expect(timed({ ms: 6 * 60_000, n: 3 }, { kind: 'declared', command: 'make deps' }).text).toBe('Setup: `make deps`. Setup takes about 6 min per agent.');
      // Warm worktrees on, or a quick setup: no hint.
      expect(timed({ ms: 6 * 60_000, n: 5, warm: true }).hint).toBeUndefined();
      const quick = timed({ ms: 40_000, n: 1 });
      expect(quick.text).toContain('Setup takes about 40 s per agent.');
      expect(quick.hint).toBeUndefined();
      // No setup recorded yet: as before.
      expect(timed(undefined).text).toBe('Worktrees install with `pnpm install` (from pnpm-lock.yaml)');
    });

    it('a check typically over a minute with no rerun of failing test files: the hint; a quick one, or one with it, none', () => {
      const tests = { id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 };
      const lint = { id: 'lint', name: 'Lint', command: 'pnpm lint', timeoutSec: 600 };
      const station = (checks: Array<typeof tests & { rerunFiles?: { command: string; report: string } }>, typicalMs: Record<string, number> | undefined, more: Partial<NonNullable<ReadinessInput['checks']>> = {}) =>
        byId(
          readinessStations(
            input({ checks: { checks, trusted: true, accepted: true, hash: 'abc', exists: true, errors: [], setup: { kind: 'lockfile', lockfile: 'pnpm-lock.yaml', command: 'pnpm install' }, ...(typicalMs ? { typicalMs } : {}), ...more } }),
          ),
          'checks',
        );
      const slow = station([lint, tests], { lint: 20_000, test: 5 * 60_000 });
      expect(slow.state).toBe('ready');
      expect(slow.hint).toBe('Tests: A flaky test reruns this whole check (about 5 min).');
      // Exactly a minute is quick; unknown is not flagged; with rerunFiles, none.
      expect(station([tests], { test: 60_000 }).hint).toBeUndefined();
      expect(station([tests], undefined).hint).toBeUndefined();
      expect(station([{ ...tests, rerunFiles: { command: 'pnpm vitest run {files}', report: 'r.json' } }], { test: 5 * 60_000 }).hint).toBeUndefined();
      // Beside the warm worktrees hint, and from an older main with no setup.
      expect(station([tests], { test: 5 * 60_000 }, { setupTypical: { ms: 6 * 60_000, n: 3, warm: false } }).hint).toMatch(/^Tests: A flaky test reruns this whole check \(about 5 min\)\. Warm worktrees/);
      const old = byId(readinessStations(input({ checks: { checks: [tests], trusted: true, accepted: true, hash: 'abc', exists: true, errors: [], typicalMs: { test: 5 * 60_000 } } })), 'checks');
      expect(old.hint).toBe('Tests: A flaky test reruns this whole check (about 5 min).');
    });

    it('declared but not accepted still asks to Accept first, whatever the setup', () => {
      const s = readinessStations(input({ checks: { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: false, hash: 'abc', exists: true, errors: [], setup: { kind: 'none', reason: 'no-lockfile' } } }));
      expect(byId(s, 'checks')).toMatchObject({ state: 'missing', action: { do: { kind: 'accept-checks' } } });
    });
  });

  it('Gate: checks off is missing', () => {
    const st = fresh();
    st.agents.verification.checks = false;
    expect(byId(readinessStations(input({ settings: st })), 'gate')).toMatchObject({ state: 'missing', action: { label: 'Open Verify work before review' } });
  });

  describe('Gate: the reviewer line names the CLI that will review', () => {
    type Pool = NonNullable<ReadinessInput['pool']>;
    const found: NonNullable<Pool['codex']> = { found: true, signedIn: 'yes', inTestedRange: true, features: {} };
    const missing = { ...found, found: false };
    /** The reviewer on, with the default settings but `over`; `pool` over Claude Code found, Codex and Antigravity not. */
    const gate = (pool: Partial<Pool> | null, over: Partial<Settings['agents']['verification']> = {}, builder: Settings['spawn']['defaultProvider'] = 'claude') => {
      const st = fresh();
      st.spawn.defaultProvider = builder;
      Object.assign(st.agents.verification, { reviewer: true }, over);
      const s = byId(readinessStations(input({ settings: st, pool: pool ? { ...signedIn, ...pool } : undefined })), 'gate');
      // A missing reviewer CLI is no fault: the review falls back.
      expect(s.state).toBe('ready');
      return s.detail;
    };

    it('the first CLI in the preference order that was found, and which ones were not', () => {
      expect(gate({ antigravity: found })).toBe('Reviewer: Antigravity');
      expect(gate({ antigravity: found, codex: found })).toBe('Reviewer: Antigravity');
      expect(gate({ antigravity: null, codex: found })).toBe('Reviewer: Codex (Antigravity is not found)');
      expect(gate({ antigravity: missing, codex: found })).toBe('Reviewer: Codex (Antigravity is not found)');
      expect(gate({ antigravity: found }, { reviewerOrder: ['codex', 'antigravity', 'claude'] })).toBe('Reviewer: Antigravity (Codex is not found)');
    });

    it("none found, or the pinned one not found: the builder's own CLI", () => {
      expect(gate({ antigravity: null, codex: null })).toBe('Reviewer: Claude Code (Antigravity is not found; Codex is not found)');
      expect(gate({ antigravity: found, codex: null }, { reviewerCli: 'codex' })).toBe('Reviewer: Claude Code (Codex is not found)');
      expect(gate({}, { reviewerCli: 'same' })).toBe('Reviewer: Claude Code');
    });

    it('Claude Code is skipped only when it is known to be missing', () => {
      expect(gate({ codex: found, claude: null }, {}, 'codex')).toBe('Reviewer: Claude Code');
      expect(gate({ codex: found, claude: missing }, {}, 'codex')).toBe('Reviewer: Codex (Claude Code is not found; Antigravity is not found)');
    });

    it("the settings' choice while detection has not answered", () => {
      expect(gate(null)).toBe('Reviewer: Antigravity');
      expect(gate({ antigravity: undefined, codex: found })).toBe('Reviewer: Antigravity');
      expect(gate({ antigravity: null, codex: undefined })).toBe('Reviewer: Antigravity');
      expect(gate({ codex: undefined }, { reviewerCli: 'codex' })).toBe('Reviewer: Codex');
      expect(gate({ codex: found, claude: undefined }, {}, 'codex')).toBe('Reviewer: Claude Code');
    });
  });

  it('Human paths: built-ins, the global list and the project list, counted', () => {
    const s = readinessStations(input({ humanPaths: { builtIn: ['a', 'b', 'c'], global: ['x'], project: ['y', 'z'], projectTrusted: true } }));
    expect(byId(s, 'human-paths')).toMatchObject({ state: 'ready', text: '3 built in · 1 for every project · 2 in this project', action: { label: 'Edit…' } });
  });

  it('Landing on Pull request: ready with gh and a remote, missing with the reason main gave', () => {
    const st = fresh();
    st.agents.landing.mode = { p1: 'pull_request' };
    expect(byId(readinessStations(input({ settings: st, pr: { available: true } })), 'landing').state).toBe('ready');
    expect(byId(readinessStations(input({ settings: st, pr: { available: false, reason: 'This project has no git remote.' } })), 'landing')).toMatchObject({ state: 'missing', text: 'Idle: This project has no git remote.' });
    expect(byId(readinessStations(input({ settings: st, pr: undefined })), 'landing').state).toBe('loading');
    expect(byId(readinessStations(input({ settings: st, pr: { available: true } })), 'landing').text).toBe('Pull request: opens the pull request once the work is Verified');
  });

  it('Landing on Merge into main: not ready until the declared checks are accepted, with the same Accept as Checks', () => {
    const st = fresh();
    st.agents.landing.mode = { p1: 'merge_main' };
    const checks = { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: false, hash: 'abc', exists: true, errors: [] };
    const before = readinessStations(input({ settings: st, checks }));
    expect(byId(before, 'landing')).toMatchObject({
      state: 'missing',
      text: "Merge into main: nothing lands until you accept this project's checks on this computer.",
      action: { label: 'Review and accept', do: { kind: 'accept-checks', hash: 'abc' } },
    });
    const after = readinessStations(input({ settings: st, checks: { ...checks, accepted: true } }));
    expect(byId(after, 'landing').state).toBe('ready');
    expect(readyCount(after).ready - readyCount(before).ready).toBe(2);
    // The other choices do not wait for the checks.
    st.agents.landing.mode = { p1: 'pull_request' };
    expect(byId(readinessStations(input({ settings: st, checks, pr: { available: true } })), 'landing').state).toBe('ready');
  });

  it('Landing on Merge into main: needs declared checks, says whether it pushes; Merge needs nothing more', () => {
    const st = fresh();
    st.agents.landing.mode = { p1: 'merge_main' };
    st.agents.landing.autoMerge = { p1: { on: true, method: 'squash', withoutRequiredChecks: false, holdWhileMainRed: true } };
    expect(byId(readinessStations(input({ settings: st })), 'landing')).toMatchObject({ state: 'missing', text: 'Merge into main: declare checks first: oIDE merges only after they pass.', action: { do: { kind: 'checks' } } });
    const checks = { checks: [{ id: 'test', name: 'Tests', command: 'pnpm test', timeoutSec: 600 }], trusted: true, accepted: true, hash: 'abc', exists: true, errors: [] };
    expect(byId(readinessStations(input({ settings: st, checks })), 'landing')).toMatchObject({ state: 'ready', text: 'Merge into main: merges Verified work once the checks pass on main merged in, without pushing' });
    st.agents.landing.localMerge = { p1: { on: false, push: true } };
    expect(byId(readinessStations(input({ settings: st, checks })), 'landing').text).toMatch(/then pushes$/);
    // No pull request to merge, so no gh call and no guard: the forge switch does not apply.
    expect(byId(readinessStations(input({ settings: st, checks })), 'merge')).toMatchObject({ state: 'ready', text: 'Merge into main: oIDE merges itself, no pull request to merge' });
    expect(byId(readinessStations(input({ settings: st, checks, mainCi: { projectId: 'p1', branch: 'main', state: 'green', workflows: [], holding: false } })), 'main-ci').detail).toBeUndefined();
  });

  describe("Merge's action by landing mode", () => {
    const on = { on: true, method: 'squash' as const, withoutRequiredChecks: false, holdWhileMainRed: true };
    const merge = (mode: 'manual' | 'pull_request' | 'merge_main', over: Partial<ReadinessInput> = {}, autoMerge = false) => {
      const st = fresh();
      st.agents.landing.mode = { p1: mode };
      if (autoMerge) st.agents.landing.autoMerge = { p1: on };
      return byId(readinessStations(input({ settings: st, pr: { available: true }, ...over })), 'merge');
    };

    it('Manual: How work lands, saying to choose Pull request first', () => {
      expect(merge('manual')).toMatchObject({
        state: 'off',
        text: 'Off: you merge by hand',
        detail: 'Auto-merge needs pull requests: choose Pull request in How work lands first.',
        action: { label: 'Choose how work lands…', do: { kind: 'landing' } },
      });
    });

    it('Pull request: the auto-merge switch, off or on and not ready', () => {
      const action = { label: 'Open Ask the forge to merge', do: { kind: 'merge' } };
      expect(merge('pull_request')).toMatchObject({ state: 'off', action });
      expect(merge('pull_request').detail).toBeUndefined();
      const main = { base: 'main', requiredChecks: 0, requiredReviews: 0, checkedAt: 0 };
      for (const guard of [null, { bases: [], reason: 'No gh.' }, { bases: [] }, { bases: [{ ...main, state: 'unknown' as const }] }, { bases: [{ ...main, state: 'unprotected' as const }] }])
        expect(merge('pull_request', { guard }, true)).toMatchObject({ state: 'missing', action });
    });

    it('Merge into main: nothing to open', () => {
      expect(merge('merge_main')).toMatchObject({ state: 'ready' });
      expect(merge('merge_main').action).toBeUndefined();
    });

    it('an untrusted project: Settings draws neither, so Landing and Merge offer nothing and Project offers Trust', () => {
      for (const mode of ['manual', 'pull_request', 'merge_main'] as const) {
        const st = fresh();
        st.agents.landing.mode = { p1: mode };
        const s = readinessStations(input({ settings: st, project: { trusted: false } }));
        expect(byId(s, 'landing').action).toBeUndefined();
        expect(byId(s, 'merge').action).toBeUndefined();
        expect(byId(s, 'project').action).toMatchObject({ do: { kind: 'trust' } });
      }
    });
  });

  it('Merge on: needs Pull request, then a protected base branch', () => {
    const st = fresh();
    st.agents.landing.autoMerge = { p1: { on: true, method: 'squash', withoutRequiredChecks: false, holdWhileMainRed: true } };
    expect(byId(readinessStations(input({ settings: st })), 'merge')).toMatchObject({ state: 'missing', action: { label: 'Choose how work lands…', do: { kind: 'landing' } } });
    st.agents.landing.mode = { p1: 'pull_request' };
    const base = { requiredChecks: 2, requiredReviews: 0, checkedAt: 0 };
    expect(byId(readinessStations(input({ settings: st, pr: { available: true }, guard: { bases: [{ base: 'main', state: 'protected', ...base }] } })), 'merge')).toMatchObject({ state: 'ready', text: 'Auto-merge on · main protected' });
    expect(byId(readinessStations(input({ settings: st, pr: { available: true }, guard: { bases: [{ base: 'main', state: 'unprotected', ...base, requiredChecks: 0 }] } })), 'merge')).toMatchObject({
      state: 'missing',
      text: 'main has no required checks, so oIDE does not ask GitHub to merge.',
    });
  });

  it('Main CI: says why it is not watched (no gh, offline), off without a remote, waits for trust', () => {
    const ci = (over: object) => byId(readinessStations(input({ mainCi: { projectId: 'p1', state: 'unknown', workflows: [], holding: false, ...over } })), 'main-ci');
    expect(ci({ reason: 'gh-missing' })).toMatchObject({ state: 'missing', text: 'Not watched: The GitHub CLI (gh) is not installed or not signed in.' });
    expect(ci({ reason: 'offline' })).toMatchObject({ state: 'missing', text: "Not watched: Offline: main's CI is read again once you are back online." });
    expect(ci({ reason: 'no-remote' }).state).toBe('off');
    expect(ci({ reason: 'fetch-off' })).toMatchObject({ state: 'off', text: expect.stringMatching(/^Off: Background fetch is off/) });
    expect(ci({ branch: 'main' })).toMatchObject({ state: 'ready', text: 'Watching main: a failing run becomes a card' });
    expect(ci({ error: 'HTTP 502' })).toMatchObject({ state: 'missing', text: 'gh could not read the runs on main: HTTP 502' });
    expect(byId(readinessStations(input({ project: { trusted: false } })), 'main-ci').state).toBe('waiting');
    expect(byId(readinessStations(input({ mainCi: undefined })), 'main-ci').state).toBe('loading');
  });

  it('Main CI red: missing, says whether auto-merge waits, and opens the card when it is on this board', () => {
    const board = boardWith([{ title: 'main is failing: CI', column: 'Proposed' }]);
    const cardId = board.cards[0]!.id;
    const st = fresh();
    st.agents.landing.autoMerge = { p1: { on: true, method: 'squash', withoutRequiredChecks: false, holdWhileMainRed: true } };
    const red = { projectId: 'p1', branch: 'main', state: 'red' as const, workflows: [{ name: 'CI', state: 'red' as const, card: { boardId: 'b1', cardId } }, { name: 'Docs', state: 'green' as const }], holding: true };
    expect(byId(readinessStations(input({ board, settings: st, mainCi: red })), 'main-ci')).toMatchObject({
      state: 'missing',
      text: 'main is failing: CI.',
      detail: 'oIDE asks GitHub to merge nothing until it is green again.',
      action: { label: 'Open the card', do: { kind: 'card', cardId } },
    });
    const other = byId(readinessStations(input({ mainCi: { ...red, holding: false, workflows: [{ name: 'CI', state: 'red', card: { boardId: 'b2', cardId: 'elsewhere' } }] } })), 'main-ci');
    expect(other).toMatchObject({ state: 'missing', detail: 'Auto-merge is not held (Settings › Projects).' });
    expect(other.action).toBeUndefined();
    expect(byId(readinessStations(input({ settings: st })), 'main-ci')).toMatchObject({ state: 'ready', text: 'main is green: a failing run becomes a card', detail: 'Auto-merge waits while it is red.' });
  });

  it('Limits: the three numbers from Settings › Agents › Autopilot, and whether triage is on', () => {
    expect(byId(readinessStations(input()), 'limits')).toMatchObject({ state: 'ready', text: 'Holds at 80% plan usage · 20 starts a day · 5 agents waiting for you · triage on', action: { do: { kind: 'limits' } } });
    const off = fresh();
    off.agents.autopilot.triage = false;
    expect(byId(readinessStations(input({ settings: off })), 'limits').text).toMatch(/ · triage off$/);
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

  describe('Accounts (the account pool)', () => {
    const withPool = (over: { accounts?: Partial<Settings['accounts']>; autopilot?: Partial<Settings['agents']['autopilot']>; defaultProvider?: Settings['spawn']['defaultProvider'] } = {}): Settings => {
      const st = fresh();
      return {
        ...st,
        spawn: { ...st.spawn, ...(over.defaultProvider ? { defaultProvider: over.defaultProvider } : {}) },
        accounts: { ...st.accounts, ...over.accounts },
        agents: { ...st.agents, autopilot: { ...st.agents.autopilot, ...over.autopilot } },
      };
    };
    const two = { list: [{ id: 'acc-work', label: 'Work' }, { id: 'acc-home', label: 'Personal' }], spawnDefault: 'acc-work' } as Partial<Settings['accounts']>;
    const cli = (found: boolean, signedIn: 'yes' | 'no' | 'unknown' = 'yes', usage?: Array<{ usedPercent: number }>) => ({ found, signedIn, inTestedRange: true, features: {}, ...(usage ? { usage } : {}) });
    const win = (utilization: number) => [{ window: 'five_hour', status: 'allowed', utilization, seenAt: NOW - 1000 }];
    const usage = (accountId: string, signedIn: 'yes' | 'no' | 'unknown', u?: number) => ({ accountId, label: accountId, signedIn, windows: u === undefined ? [] : win(u), tokensToday: 0 });
    const accounts = (settings: Settings, pool: Partial<NonNullable<ReadinessInput['pool']>> = {}) => byId(readinessStations(input({ settings, pool: { ...signedIn, usage: [usage('default', 'yes'), usage('acc-work', 'yes'), usage('acc-home', 'yes')], ...pool } })), 'accounts');

    it('one sign-in only: ready, nothing to choose', () => {
      const s = accounts(fresh(), { codex: cli(false), antigravity: cli(false) });
      expect(s).toMatchObject({ state: 'ready', text: 'Claude Code · Default: the only sign-in' });
      expect(s.action).toBeUndefined();
    });

    it("several sign-ins on Spawn's default: ready, names the default and offers Choose…", () => {
      expect(accounts(withPool({ accounts: two }))).toMatchObject({ state: 'ready', text: "Spawn's default: Work (Claude Code). 3 sign-ins available", action: { label: 'Choose…', do: { kind: 'accounts' } } });
      // One account plus Codex is two sign-ins; Spawn's default CLI is Codex.
      expect(accounts(withPool({ defaultProvider: 'codex' }), { codex: cli(true) })).toMatchObject({ state: 'ready', text: "Spawn's default: Codex. 2 sign-ins available" });
    });

    it('a pool: the strategy over its members, with each known usage', () => {
      const settings = withPool({ accounts: two, autopilot: { pick: 'round_robin', pool: [{ provider: 'claude', account: 'acc-work' }, { provider: 'claude', account: 'acc-home' }, { provider: 'codex' }] } });
      const s = accounts(settings, { codex: cli(true, 'yes', [{ usedPercent: 12 }]), usage: [usage('acc-work', 'yes', 0.42), usage('acc-home', 'unknown')] });
      expect(s).toMatchObject({ state: 'ready', text: 'Round robin over Work, Personal (Claude Code) and Codex', detail: 'Usage: Work 42% · Codex 12%. Sign-in not known until the first agent starts: Personal (Claude Code)', action: { do: { kind: 'accounts' } } });
      expect(accounts({ ...settings, agents: { ...settings.agents, autopilot: { ...settings.agents.autopilot, pick: 'least_usage' } } }, { codex: cli(true) }).text).toBe('Least usage over Work, Personal (Claude Code) and Codex');
    });

    it('missing when every member is signed out', () => {
      const settings = withPool({ accounts: two, autopilot: { pick: 'least_usage', pool: [{ provider: 'claude', account: 'acc-work' }, { provider: 'codex' }] } });
      const s = accounts(settings, { codex: cli(true, 'no'), usage: [usage('acc-work', 'no')] });
      expect(s).toMatchObject({
        state: 'missing',
        text: 'None of the sign-ins Autopilot may use can start an agent. Signed out: Work (Claude Code) and Codex.',
        action: { label: 'Sign in to Work', do: { kind: 'sign-in', provider: 'claude', account: 'acc-work', label: 'Work' } },
        also: { label: 'Choose…', do: { kind: 'accounts' } },
      });
    });

    it('one usable member and one signed out: ready, the other named', () => {
      const settings = withPool({ accounts: two, autopilot: { pick: 'round_robin', pool: [{ provider: 'claude', account: 'acc-work' }, { provider: 'claude', account: 'acc-home' }] } });
      const s = accounts(settings, { usage: [usage('acc-work', 'yes'), usage('acc-home', 'no')] });
      expect(s).toMatchObject({ state: 'ready', text: 'Round robin over Work, Personal (Claude Code)', detail: 'Signed out: Personal (Claude Code)', action: { do: { kind: 'accounts' } } });
      expect(s.also).toBeUndefined();
    });

    it('the only account signed out: missing, offers Sign in, and the count follows', () => {
      const out = { ...signedIn, usage: [usage('default', 'no')] };
      const s = accounts(fresh(), out);
      expect(s).toMatchObject({
        state: 'missing',
        text: "Default (Claude Code) is signed out, so Autopilot can't start an agent.",
        action: { label: 'Sign in', do: { kind: 'sign-in', provider: 'claude', account: 'default', label: 'Default' } },
      });
      // One sign-in only: nothing to choose.
      expect(s.also).toBeUndefined();
      const count = (pool: ReadinessInput['pool']) => readyCount(readinessStations(input({ pool }))).ready;
      expect(count(out)).toBe(count(signedIn) - 1);
    });

    it("the only account's CLI missing: missing, leads to that CLI's settings", () => {
      // The last known sign-in does not matter: nothing can run it.
      const s = accounts(fresh(), { claude: cli(false) });
      expect(s).toMatchObject({ state: 'missing', text: "The Claude Code CLI is not found, so Autopilot can't start an agent.", action: { label: 'Install…', do: { kind: 'cli', provider: 'claude' } } });
      expect(s.also).toBeUndefined();
      // Two accounts on the one missing CLI read the same.
      const pool = withPool({ accounts: two, autopilot: { pick: 'round_robin', pool: [{ provider: 'claude', account: 'acc-work' }, { provider: 'claude', account: 'acc-home' }] } });
      expect(accounts(pool, { claude: cli(false) })).toMatchObject({ state: 'missing', text: "The Claude Code CLI is not found, so Autopilot can't start an agent.", also: { do: { kind: 'accounts' } } });
    });

    it('a sign-in not known yet: neither ready nor missing; checked while a detection runs', () => {
      const none = { usage: [usage('default', 'unknown')] };
      const s = accounts(fresh(), none);
      expect(s).toMatchObject({ state: 'unknown', text: 'The sign-in of Default (Claude Code) is not known until the first agent starts.' });
      expect(s.action).toBeUndefined();
      const checking = { state: 'loading', text: 'Checking the sign-in of Default (Claude Code)…' };
      expect(accounts(fresh(), { ...none, checking: { claude: true } })).toMatchObject(checking);
      // Another CLI's detection is not this one's; Claude Code's own first one is.
      expect(accounts(fresh(), { ...none, checking: { codex: true } }).state).toBe('unknown');
      expect(accounts(fresh(), { claude: undefined })).toMatchObject(checking);
      // Main could not say: not called missing.
      expect(accounts(fresh(), { claude: null }).state).toBe('unknown');
      expect(readyCount([s])).toEqual({ ready: 0, total: 1 });
    });

    it('a pool with nothing usable and a sign-in not known yet: not known, the signed-out one named with Sign in', () => {
      const settings = withPool({ accounts: two, autopilot: { pick: 'round_robin', pool: [{ provider: 'claude', account: 'acc-work' }, { provider: 'claude', account: 'acc-home' }] } });
      expect(accounts(settings, { usage: [usage('acc-work', 'no')] })).toMatchObject({
        state: 'unknown',
        text: 'The sign-in of Personal (Claude Code) is not known until the first agent starts.',
        detail: 'Signed out: Work (Claude Code)',
        action: { label: 'Sign in', do: { kind: 'sign-in', account: 'acc-work' } },
        also: { do: { kind: 'accounts' } },
      });
    });

    it("Spawn's default: the member Autopilot would start on counts, not the other sign-ins", () => {
      expect(accounts(withPool({ accounts: two }), { usage: [usage('default', 'yes'), usage('acc-work', 'no')] })).toMatchObject({ state: 'missing', text: "Work (Claude Code) is signed out, so Autopilot can't start an agent.", also: { do: { kind: 'accounts' } } });
      expect(accounts(withPool({ defaultProvider: 'antigravity' }), { antigravity: cli(true, 'no') })).toMatchObject({ state: 'missing', action: { do: { kind: 'sign-in', provider: 'antigravity', label: 'Antigravity' } } });
      // Autopilot passes over a signed-out Codex, or a CLI that is not found, for Claude Code: ready, and named.
      const codex = withPool({ defaultProvider: 'codex' });
      expect(accounts(codex, { codex: cli(true, 'no') })).toMatchObject({ state: 'ready', text: "Spawn's default: Default (Claude Code). 2 sign-ins available", detail: 'Signed out: Codex' });
      expect(accounts(codex, { codex: cli(false) })).toMatchObject({ state: 'ready', detail: 'CLI not found: Codex' });
      // Neither can start: both named, Sign in before Install.
      expect(accounts(codex, { claude: cli(false), codex: cli(true, 'no') })).toMatchObject({
        state: 'missing',
        text: 'None of the sign-ins Autopilot may use can start an agent. Signed out: Codex. CLI not found: Claude Code.',
        action: { label: 'Sign in', do: { kind: 'sign-in', provider: 'codex' } },
      });
    });

    it('missing when the chosen accounts were removed or the CLIs are no longer found, saying which', () => {
      const pool = [{ provider: 'claude' as const, account: 'acc-gone' }, { provider: 'claude' as const, account: 'acc-old' }];
      const removed = accounts(withPool({ autopilot: { pick: 'round_robin', pool } }));
      expect(removed).toMatchObject({ state: 'missing', text: 'Round robin has no member left: the 2 accounts you chose were removed in Settings › Claude Code › Accounts.' });
      expect(removed.detail).toContain("falls back to Spawn's default: Default (Claude Code)");
      const lost = accounts(withPool({ autopilot: { pick: 'least_usage', pool: [{ provider: 'codex' }, { provider: 'antigravity' }] } }), { codex: cli(false), antigravity: null });
      expect(lost).toMatchObject({ state: 'missing', text: 'Least usage has no member left: Codex and Antigravity are no longer found.', action: { label: 'Install Codex…', do: { kind: 'cli', provider: 'codex' } }, also: { do: { kind: 'accounts' } } });
      // Some left: ready, the lost one noted.
      const partly = accounts(withPool({ accounts: two, autopilot: { pick: 'round_robin', pool: [{ provider: 'claude', account: 'acc-work' }, { provider: 'codex' }] } }));
      expect(partly).toMatchObject({ state: 'ready', text: 'Round robin over Work (Claude Code)', detail: 'CLI not found: Codex' });
    });

    it("reads while main hasn't said which CLIs it found", () => {
      expect(accounts(fresh(), { codex: undefined }).state).toBe('loading');
      expect(byId(readinessStations(input({ pool: undefined })), 'accounts').state).toBe('loading');
    });
  });
});
