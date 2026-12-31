import { describe, expect, it } from 'vitest';
import { placeOf } from '../lib/line';
import { agents as fixtureAgents } from '../lib/mock/fixtures';
import type { AgentVerification } from '@oide/protocol';
import { agentsInScope, artifactAgentMarks, artifactAgentWaits, countAgents, heldForChecksList, isGateFailed, lineAlarms, isNeedsYou, isReview, isRunning, isVerifying, MAX_EVENTS_PER_AGENT, needsAPerson, nextNeedOfKind, nextNeedsYou, stepAgent, useAgents } from './agents';

describe('agent selectors (design fixtures)', () => {
  const byId = Object.fromEntries(fixtureAgents.map((a) => [a.id, a]));
  const order = fixtureAgents.map((a) => a.id);

  it('scopes by project', () => {
    expect(agentsInScope(byId, order, 'all')).toHaveLength(6);
    expect(agentsInScope(byId, order, 'billing-api').map((a) => a.id)).toEqual(['a-webhook', 'a-invoice']);
  });

  it('counts like the canvas header (running, needs you, review)', () => {
    const c = countAgents(fixtureAgents);
    expect(c).toMatchObject({ total: 6, running: 3, needsYou: 2, review: 1 });
    expect(c.subagentsActive).toBeGreaterThan(0);
  });

  it('a turn that ended without a question is not in Needs you, Running or Review (ADR 0064)', () => {
    const ended = { ...byId['a-invoice']!, status: 'turn-ended' as const };
    expect([isNeedsYou(ended), isRunning(ended), isReview(ended)]).toEqual([false, false, false]);
    const list = fixtureAgents.map((a) => (a.id === ended.id ? ended : a));
    expect(countAgents(list)).toMatchObject({ total: 6, running: 3, needsYou: 1, review: 1 });
    expect(nextNeedsYou(list, 'a-bridge')?.id).toBe('a-bridge');
    const art = { ...ended, artifactId: 'art-1', workIn: 'artifact-folder' as const };
    expect(artifactAgentWaits(art)).toBe(false);
    expect(artifactAgentMarks([art]).has('art-1')).toBe(false);
  });

  it('N jumps to the next agent that needs you, wrapping', () => {
    expect(nextNeedsYou(fixtureAgents)?.id).toBe('a-bridge');
    expect(nextNeedsYou(fixtureAgents, 'a-bridge')?.id).toBe('a-invoice');
    expect(nextNeedsYou(fixtureAgents, 'a-invoice')?.id).toBe('a-bridge');
  });

  describe("nextNeedOfKind: Focus's N", () => {
    const at = (id: string, patch: object) => ({ ...byId['a-docs']!, id, ...patch });
    const p1 = at('p1', { status: 'needs-permission' });
    const p2 = at('p2', { status: 'needs-permission' });
    const q1 = at('q1', { status: 'has-question' });
    const q2 = at('q2', { status: 'has-question' });
    const e1 = at('e1', { status: 'error' });
    const busy = at('busy', { status: 'running' });
    const list = [p1, p2, q1, q2, e1, busy];
    const next = (agents: typeof list, id: string | undefined, kind?: string) => nextNeedOfKind(agents, id, kind, (a) => placeOf(a).mark)?.id;

    it('the same kind comes first, wrapping around within it', () => {
      expect(next(list, 'p1', 'permission')).toBe('p2');
      expect(next(list, 'p2', 'permission')).toBe('p1');
      expect(next(list, 'q2', 'question')).toBe('q1');
    });

    it('an answered agent needs nothing any more: still on to the same kind', () => {
      expect(next([p1, q2, e1, { ...q1, status: 'running' }], 'q1', 'question')).toBe('q2');
    });

    it('then the other kinds, in the order of the list and wrapping around', () => {
      expect(next([p1, q1, e1, busy], 'q1', 'question')).toBe('e1');
      expect(next([p1, q1, e1, busy], 'e1', 'stopped')).toBe('p1');
      expect(next(list, 'busy')).toBe('p1');
      expect(next(list, undefined)).toBe('p1');
    });

    it('none left: never the open agent itself', () => {
      expect(next([q1, busy], 'q1', 'question')).toBeUndefined();
      expect(next([busy], 'busy')).toBeUndefined();
      expect(next([], undefined)).toBeUndefined();
    });
  });

  describe('the verification gate (ADR 0036)', () => {
    const gate = (state: AgentVerification['state']): AgentVerification => ({ state, round: 1, maxRounds: 3, checks: 'passed', reviewer: 'off', startedAt: 1 });
    const webhook = byId['a-webhook']!;

    it('checking or reviewing: Running, not Review; a failed gate: Needs you, not Review', () => {
      for (const state of ['checking', 'reviewing'] as const) {
        const a = { ...webhook, verification: gate(state) };
        expect([isVerifying(a), isRunning(a), isReview(a), isNeedsYou(a)]).toEqual([true, true, false, false]);
      }
      const failed = { ...webhook, verification: gate('failed') };
      expect([isGateFailed(failed), isRunning(failed), isReview(failed), isNeedsYou(failed)]).toEqual([true, false, false, true]);
      // Declared checks that did not run: over to you like a failed gate, never under Review.
      const missing = { ...webhook, verification: gate('checks-missing') };
      expect([isGateFailed(missing), isRunning(missing), isReview(missing), isNeedsYou(missing)]).toEqual([true, false, false, true]);
      const verified = { ...webhook, verification: gate('verified') };
      expect([isRunning(verified), isReview(verified), isNeedsYou(verified)]).toEqual([false, true, false]);
      // A stale gate state never makes a working agent "need you" or count twice.
      const working = { ...webhook, status: 'running' as const, verification: gate('failed') };
      expect([isRunning(working), isNeedsYou(working), isReview(working)]).toEqual([true, false, false]);
    });

    it('a failed gate does not hide Needs a person (ADR 0035): both show, also after a fix turn ended without a submit', () => {
      const needsPerson = { count: 1, sample: [{ path: '.oide/checks.json', pattern: '.oide/**', source: 'built-in' as const }], submittedAt: 1 };
      for (const status of ['ready-for-review', 'done'] as const) {
        for (const state of ['failed', 'checks-missing'] as const) {
          const a = { ...webhook, status, needsPerson, verification: gate(state) };
          expect([isGateFailed(a), needsAPerson(a), isNeedsYou(a), isReview(a)]).toEqual([true, true, true, false]);
        }
      }
      // While the gate checks, nobody is needed yet; a working agent neither.
      expect(needsAPerson({ ...webhook, needsPerson, verification: gate('checking') })).toBe(false);
      expect(needsAPerson({ ...webhook, status: 'running', needsPerson, verification: gate('failed') })).toBe(false);
    });

    it('over its budget per card (ADR 0039): paused or stopped with the note is Needs you; working again is not', () => {
      const budget = { tokens: 2_100_000, workingMs: 3_600_000, maxTokens: 2_000_000, maxMs: 10_800_000, budgets: 1, over: { kind: 'tokens' as const, at: 1 } };
      for (const status of ['paused', 'stopped'] as const) {
        const a = { ...webhook, status, budget };
        expect([isNeedsYou(a), isRunning(a), isReview(a)]).toEqual([true, false, false]);
      }
      expect(isNeedsYou({ ...webhook, status: 'running', budget })).toBe(false);
      // A plain pause, or spend under the cap, is not.
      expect(isNeedsYou({ ...webhook, status: 'paused' })).toBe(false);
      expect(isNeedsYou({ ...webhook, status: 'paused', budget: { ...budget, over: undefined } })).toBe(false);
    });

    it('a turn Auto mode stopped (autoBlocked): Needs you, not Review, until the person writes; a running turn is not', () => {
      const autoBlocked = { count: 1, last: { toolUseId: 't1', tool: 'Bash', summary: 'Run curl', at: 1 } };
      for (const status of ['ready-for-review', 'has-question', 'turn-ended'] as const) {
        const a = { ...webhook, status, autoBlocked };
        expect([isNeedsYou(a), isRunning(a), isReview(a)]).toEqual([true, false, false]);
      }
      expect(isNeedsYou({ ...webhook, status: 'running', autoBlocked })).toBe(false);
      // Cleared (the person wrote, or changed the mode): Review again.
      const cleared = { ...webhook, status: 'ready-for-review' as const };
      expect([isNeedsYou(cleared), isReview(cleared)]).toEqual([false, true]);
    });

    it('an artifact agent Auto mode stopped carries the needs-you mark (rail item, grid dots, tabs) until it is cleared', () => {
      const autoBlocked = { count: 2, last: { toolUseId: 't2', tool: 'Bash', summary: 'Run curl', at: 1 } };
      const art = { ...webhook, artifactId: 'art-1', workIn: 'artifact-folder' as const, status: 'ready-for-review' as const };
      expect(artifactAgentWaits({ ...art, autoBlocked })).toBe(true);
      expect(artifactAgentMarks([{ ...art, autoBlocked }]).get('art-1')).toBe('needs-you');
      // Sending a message clears autoBlocked: no mark for a turn that is ready for review.
      expect(artifactAgentWaits(art)).toBe(false);
      expect(artifactAgentMarks([art]).has('art-1')).toBe(false);
      // An archived conversation never marks the artifact.
      expect(artifactAgentWaits({ ...art, autoBlocked, archived: { at: 1, reason: 'archived-by-user', worktreeRemoved: false } })).toBe(false);
    });

    it('an artifact agent whose turn ended without the answer of the Vault keeps the needs-you mark until there is one', () => {
      const art = { ...webhook, artifactId: 'art-1', workIn: 'artifact-folder' as const, vaultWait: { since: 1, locked: false, requestId: 'r1', noAnswer: true as const } };
      for (const status of ['ready-for-review', 'turn-ended'] as const) {
        expect(artifactAgentWaits({ ...art, status })).toBe(true);
        expect(artifactAgentMarks([{ ...art, status }]).get('art-1')).toBe('needs-you');
        expect(artifactAgentWaits({ ...art, status, vaultWait: undefined })).toBe(false);
      }
      expect(artifactAgentWaits({ ...art, status: 'running' })).toBe(false);
    });

    it('counts and N follow the gate', () => {
      const list = fixtureAgents.map((a) => (a.id === 'a-webhook' ? { ...a, verification: gate('failed') } : a));
      expect(countAgents(list)).toMatchObject({ running: 3, needsYou: 3, review: 0 });
      expect(nextNeedsYou(list, 'a-bridge')?.id).toBe('a-webhook');
      const checking = fixtureAgents.map((a) => (a.id === 'a-webhook' ? { ...a, verification: gate('checking') } : a));
      expect(countAgents(checking)).toMatchObject({ running: 4, needsYou: 2, review: 0 });
    });
  });

  describe('one alarm for the line (verification.md › Overloaded machine)', () => {
    const held = (id: string, agents: number): AgentVerification => ({ state: 'failed', round: 0, maxRounds: 3, checks: 'failed', reviewer: 'off', startedAt: 1, line: { id, agents, files: ['src/a.test.ts'] } });

    it('agents held for one alarm count once under Needs you; lineAlarms groups them', () => {
      const ids = ['a-webhook', 'a-docs'];
      const list = fixtureAgents.map((a) => (ids.includes(a.id) ? { ...a, status: 'ready-for-review' as const, verification: held('L1', ids.indexOf(a.id) === 0 ? 2 : 3) } : a));
      const plain = fixtureAgents.map((a) => (ids.includes(a.id) ? { ...a, status: 'ready-for-review' as const, verification: { ...held('L1', 2), line: undefined } } : a));
      expect(countAgents(list).needsYou).toBe(countAgents(plain).needsYou - 1);
      const alarms = lineAlarms(list);
      expect(alarms).toHaveLength(1);
      expect(alarms[0]).toMatchObject({ id: 'L1', count: 3, files: ['src/a.test.ts'] });
      expect(alarms[0]!.agents.map((a) => a.id).sort()).toEqual([...ids].sort());
    });
  });

  describe('one notice for a changed checks list (verification.md › A changed checks list)', () => {
    const missing = (m: AgentVerification['missing']): AgentVerification => ({ state: 'checks-missing', missing: m, round: 0, maxRounds: 3, checks: 'skipped', reviewer: 'off', startedAt: 1 });

    it("agents of one project held for its unaccepted list count once under Needs you; other reasons count each", () => {
      const ids = ['a-webhook', 'a-docs'];
      const project = fixtureAgents.find((a) => a.id === ids[0])!.projectId;
      const put = (m: AgentVerification['missing']) => fixtureAgents.map((a) => (ids.includes(a.id) ? { ...a, projectId: project, status: 'ready-for-review' as const, verification: missing(m) } : a));
      const held = put('not-accepted');
      expect(heldForChecksList(held.find((a) => a.id === ids[0])!)).toBe(project);
      expect(countAgents(held).needsYou).toBe(countAgents(put('not-run')).needsYou - 1);
      expect(heldForChecksList(put('unreadable').find((a) => a.id === ids[0])!)).toBeUndefined();
    });

    it('a check run that waits for the accept counts under Needs you only, once per project', () => {
      const ids = ['a-webhook', 'a-docs'];
      const project = fixtureAgents.find((a) => a.id === ids[0])!.projectId;
      const checking: AgentVerification = { state: 'checking', round: 0, maxRounds: 3, checks: 'running', reviewer: 'off', startedAt: 1 };
      const put = (waiting: 'machine' | 'accept') =>
        fixtureAgents.map((a) =>
          ids.includes(a.id) ? { ...a, projectId: project, status: 'ready-for-review' as const, verification: checking, checksRun: { state: 'queued' as const, trigger: 'submit' as const, startedAt: 1, waiting, checks: [] } } : a,
        );
      const one = put('accept').find((a) => a.id === ids[0])!;
      expect([isNeedsYou(one), isRunning(one), isReview(one)]).toEqual([true, false, false]);
      expect(heldForChecksList(one)).toBe(project);
      expect(countAgents(put('accept')).needsYou).toBe(countAgents(put('machine')).needsYou + 1);
    });
  });

  it('J/K step with wrap-around', () => {
    expect(stepAgent(fixtureAgents, 'a-docs', 1)?.id).toBe('a-shell');
    expect(stepAgent(fixtureAgents, 'a-shell', -1)?.id).toBe('a-docs');
    expect(stepAgent([], undefined, 1)).toBeUndefined();
  });
});

describe('useAgents store', () => {
  it('applies summaries and batches, capping the live tail', () => {
    const s = useAgents.getState();
    s.applySummary(fixtureAgents[0]!);
    expect(useAgents.getState().order).toEqual([fixtureAgents[0]!.id]);
    const events = Array.from({ length: MAX_EVENTS_PER_AGENT + 10 }, (_, i) => ({ type: 'stderr' as const, agentId: 'a-shell', seq: i, ts: i, text: 'x' }));
    s.applyBatch([...events, { type: 'partial', agentId: 'a-shell', seq: 99999, ts: 0, kind: 'text', delta: 'h' }]);
    const tail = useAgents.getState().events['a-shell']!;
    expect(tail).toHaveLength(MAX_EVENTS_PER_AGENT);
    expect(tail[0]!.seq).toBe(10);
    s.prependHistory('a-shell', [{ type: 'stderr', agentId: 'a-shell', seq: 3, ts: 0, text: 'old' }]);
    expect(useAgents.getState().events['a-shell']![0]!.seq).toBe(3);
    s.remove('a-shell');
    expect(useAgents.getState().byId['a-shell']).toBeUndefined();
  });

  it('a batch of only streaming deltas leaves the state alone (no subscriber runs)', () => {
    const s = useAgents.getState();
    s.applyBatch([{ type: 'stderr', agentId: 'a-delta', seq: 1, ts: 1, text: 'x' }]);
    const before = useAgents.getState().events;
    let calls = 0;
    const off = useAgents.subscribe(() => calls++);
    s.applyBatch([{ type: 'partial', agentId: 'a-delta', seq: 2, ts: 2, kind: 'text', delta: 'h' }]);
    expect(calls).toBe(0);
    expect(useAgents.getState().events).toBe(before);
    s.applyBatch([
      { type: 'stderr', agentId: 'a-delta', seq: 3, ts: 3, text: 'y' },
      { type: 'stderr', agentId: 'a-other', seq: 1, ts: 3, text: 'z' },
    ]);
    off();
    expect(calls).toBe(1);
    expect(useAgents.getState().events['a-delta']!.map((e) => e.seq)).toEqual([1, 3]);
    expect(useAgents.getState().events['a-other']!.map((e) => e.seq)).toEqual([1]);
    s.remove('a-delta');
    s.remove('a-other');
  });
});
