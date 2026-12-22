import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, HeardEventsNotice, UserMessage } from '@oide/protocol';
import { oideNoticeText } from '@oide/agent-core';
import { BATCH_MS, BUSY_GAP_MS, OrchestratorHeardService, type OrchestratorHeardDeps } from './orchestrator-heard.js';

const agent = (id: string, patch: Partial<AgentSummary> = {}): AgentSummary => ({ id, title: `Agent ${id}`, projectId: 'p1', status: 'running', createdAt: 0, ...patch }) as AgentSummary;

function setup(o: { enabled?: boolean; busy?: boolean; delivery?: 'now' | 'held' | 'woke' | 'off'; gateHolds?: boolean } = {}) {
  const state = { enabled: o.enabled ?? true, busy: o.busy ?? false, delivery: o.delivery ?? 'woke', gateHolds: o.gateHolds ?? false };
  const sent: HeardEventsNotice[] = [];
  const tracked: unknown[] = [];
  const deps: OrchestratorHeardDeps = {
    enabled: () => state.enabled,
    deliver: (m: UserMessage) => {
      if (state.delivery !== 'off') sent.push(m as HeardEventsNotice);
      return state.delivery;
    },
    busy: () => state.busy,
    ignored: (id) => id === 'orch' || id === 'rev',
    gateHolds: () => state.gateHolds,
    projectName: () => 'shop',
    track: (p) => void tracked.push(p),
    now: () => Date.now(),
  };
  const svc = new OrchestratorHeardService(deps);
  /** One agent's turn: seen running, then `to`. */
  const turn = (id: string, to: Partial<AgentSummary>) => {
    svc.observe(agent(id));
    svc.observe(agent(id, to));
  };
  const kinds = () => sent.map((m) => m.events.map((e) => e.kind));
  return { svc, sent, tracked, state, turn, kinds };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});
afterEach(() => vi.useRealTimers());

describe('OrchestratorHeardService: batching', () => {
  it('events within 3 s go out as one notice, after the window', () => {
    const t = setup();
    t.turn('a', { status: 'ready-for-review', review: { summary: 'Landing page done' } as never });
    vi.advanceTimersByTime(1_000);
    t.turn('b', { status: 'error', error: 'CLI exited' });
    vi.advanceTimersByTime(1_000);
    t.svc.mainCiFailing('p1', 'CI');
    expect(t.sent).toEqual([]);
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.kinds()).toEqual([['finished', 'failed', 'main-ci-failing']]);
    const [fin, failed, ci] = t.sent[0]!.events;
    expect(fin).toMatchObject({ agent: { agentId: 'a', title: 'Agent a' }, project: 'shop', ended: 'ready-for-review', detail: 'Landing page done' });
    expect(failed).toMatchObject({ detail: 'CLI exited' });
    expect(ci).toMatchObject({ project: 'shop', detail: 'workflow CI' });
    expect(ci!.agent).toBeUndefined();
    expect(t.tracked).toEqual([{ events: 3, needs_you: false, delivery: 'woke' }]);
  });

  it('a turn that asked nothing is told as ended, not as waiting for an answer (ADR 0064)', () => {
    const t = setup();
    t.turn('a', { status: 'turn-ended', lastMessage: 'All done.' });
    t.turn('b', { status: 'has-question', lastMessage: 'Which option?' });
    vi.advanceTimersByTime(BATCH_MS);
    const [ended, asked] = t.sent[0]!.events;
    expect(ended).toMatchObject({ kind: 'finished', ended: 'turn-ended', detail: 'All done.' });
    expect(asked).toMatchObject({ kind: 'finished', ended: 'has-question' });
    const text = oideNoticeText({ kind: 'oide-notice', notice: 'event', events: [ended!] });
    expect(text).toContain('finished its turn without submitting work or asking anything');
    expect(text).not.toContain('waits for an answer');
    expect(oideNoticeText({ kind: 'oide-notice', notice: 'event', events: [asked!] })).toContain('waits for an answer in its chat');
  });

  it('while a turn runs or the person talks, at most one notice every 20 s', () => {
    const t = setup({ busy: true, delivery: 'now' });
    t.turn('a', { status: 'ready-for-review' });
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent).toHaveLength(1);
    t.turn('b', { status: 'done' });
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent).toHaveLength(1);
    t.turn('c', { status: 'has-question' });
    // The last notice went out at 3 s: the next at 23 s.
    vi.advanceTimersByTime(BUSY_GAP_MS - BATCH_MS - 1);
    expect(t.sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(t.kinds()).toEqual([['finished'], ['finished', 'finished']]);

    // The person talking counts as busy too.
    t.state.busy = false;
    t.svc.setTalking(true);
    t.turn('d', { status: 'done' });
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent).toHaveLength(2);
    vi.advanceTimersByTime(BUSY_GAP_MS);
    expect(t.sent).toHaveLength(3);
  });

  it('when idle, notices go after the 3 s window, not 20 s apart', () => {
    const t = setup();
    t.turn('a', { status: 'done' });
    vi.advanceTimersByTime(BATCH_MS);
    t.turn('b', { status: 'done' });
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent).toHaveLength(2);
  });
});

describe('OrchestratorHeardService: Needs you', () => {
  it('a permission prompt goes at once, taking what waited with it, even right after a notice while busy', () => {
    const t = setup({ busy: true, delivery: 'now' });
    t.turn('a', { status: 'done' });
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent).toHaveLength(1);
    t.turn('b', { status: 'done' });
    t.turn('c', { status: 'needs-permission', pendingPermission: { requestId: 'r1', toolName: 'Bash', input: {}, summary: 'Run npm install' } as never });
    expect(t.kinds()).toEqual([['finished'], ['finished', 'needs-permission']]);
    expect(t.sent[1]!.events[1]).toMatchObject({ agent: { agentId: 'c' }, detail: 'Run npm install' });
    expect(t.tracked.at(-1)).toEqual({ events: 2, needs_you: true, delivery: 'now' });
    // Nothing left behind for the timer.
    vi.advanceTimersByTime(BUSY_GAP_MS);
    expect(t.sent).toHaveLength(2);
  });

  it('an AskUserQuestion is a question, and Auto mode stopping a turn is Needs you too, both at once', () => {
    const t = setup();
    const ask = { requestId: 'r2', toolName: 'AskUserQuestion', input: { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Red', description: 'r' }, { label: 'Blue', description: 'b' }], multiSelect: false }] }, summary: 'Ask' };
    t.turn('a', { status: 'needs-permission', pendingPermission: ask as never });
    expect(t.sent[0]!.events[0]).toMatchObject({ kind: 'question', detail: 'Which colour?' });
    t.turn('b', { status: 'ready-for-review', autoBlocked: { count: 1, last: { toolUseId: 't1', tool: 'Bash', summary: 'Run curl', at: 1 } } as never });
    expect(t.kinds()).toEqual([['question'], ['auto-blocked']]);
    // The same prompt seen again is not told twice.
    t.svc.observe(agent('a', { status: 'needs-permission', pendingPermission: ask as never }));
    vi.advanceTimersByTime(BUSY_GAP_MS);
    expect(t.sent).toHaveLength(2);
  });
});

describe('OrchestratorHeardService: the switch and an orchestrator that is not running', () => {
  it('the switch off sends nothing and keeps nothing', () => {
    const t = setup({ enabled: false });
    t.turn('a', { status: 'done' });
    t.turn('b', { status: 'needs-permission', pendingPermission: { requestId: 'r1', toolName: 'Bash', input: {}, summary: 'x' } as never });
    t.svc.mainCiFailing('p1', 'CI');
    vi.advanceTimersByTime(BUSY_GAP_MS * 2);
    expect(t.sent).toEqual([]);
    expect(t.svc.waiting).toEqual([]);
    // Turned on later: what happened while off never goes out.
    t.state.enabled = true;
    t.svc.orchestratorChanged();
    vi.advanceTimersByTime(BUSY_GAP_MS);
    expect(t.sent).toEqual([]);
  });

  it('switched off while events wait: they are dropped', () => {
    const t = setup();
    t.turn('a', { status: 'done' });
    t.state.enabled = false;
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent).toEqual([]);
    expect(t.svc.waiting).toEqual([]);
  });

  it('not running: nothing is sent, only the last 20 are kept, and they go out once it runs', () => {
    const t = setup({ delivery: 'off' });
    for (let i = 0; i < 30; i++) {
      t.turn(`a${i}`, { status: 'done' });
      vi.advanceTimersByTime(BATCH_MS);
    }
    t.turn('p', { status: 'needs-permission', pendingPermission: { requestId: 'r1', toolName: 'Bash', input: {}, summary: 'x' } as never });
    vi.advanceTimersByTime(BUSY_GAP_MS);
    expect(t.sent).toEqual([]);
    expect(t.svc.waiting).toHaveLength(20);
    expect(t.svc.waiting.at(-1)).toMatchObject({ kind: 'needs-permission' });
    expect(t.svc.waiting[0]).toMatchObject({ agent: { agentId: 'a11' } });

    t.state.delivery = 'woke';
    t.svc.orchestratorChanged();
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.events).toHaveLength(20);
    expect(t.svc.waiting).toEqual([]);
  });
});

describe('OrchestratorHeardService: what counts', () => {
  it('the first summary of an agent, the orchestrator and reviewers say nothing', () => {
    const t = setup();
    t.svc.observe(agent('fresh', { status: 'ready-for-review' }));
    t.turn('orch', { status: 'has-question', kind: 'orchestrator' });
    t.turn('rev', { status: 'error' });
    t.svc.gateEnded('rev', { outcome: 'verified' }, agent('rev'));
    vi.advanceTimersByTime(BUSY_GAP_MS);
    expect(t.sent).toEqual([]);
  });

  it('with the gate on, the verdict tells it, not the submit; a gate that steps aside tells the finished turn', () => {
    const t = setup({ gateHolds: true });
    t.turn('a', { status: 'ready-for-review' });
    t.turn('b', { status: 'ready-for-review' });
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent).toEqual([]);
    t.svc.gateEnded('a', { outcome: 'verified' }, agent('a', { status: 'ready-for-review' }));
    t.svc.gateEnded('b', { outcome: 'skipped' }, agent('b', { status: 'ready-for-review' }));
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.kinds()).toEqual([['verified', 'finished']]);
  });

  it('gate verdicts: sent back, failed, needs a person; a quiet re-verify and a skip it did not hold say nothing', () => {
    const t = setup();
    t.svc.observe(agent('a', { status: 'ready-for-review', verification: { state: 'checking' } as never }));
    t.svc.observe(agent('a', { status: 'running', verification: { state: 'fixing', fixing: 'checks' } as never }));
    t.svc.gateEnded('b', { outcome: 'failed', message: 'Tests fail' }, agent('b'));
    t.svc.gateEnded('c', { outcome: 'needs-person' }, agent('c'));
    t.svc.gateEnded('d', { outcome: 'verified', mergeOnly: true }, agent('d'));
    t.svc.gateEnded('e', { outcome: 'verified', again: true }, agent('e'));
    t.svc.gateEnded('f', { outcome: 'skipped' }, agent('f', { status: 'ready-for-review' }));
    t.svc.gateEnded('g', { outcome: 'failed', quiet: true }, agent('g'));
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.kinds()).toEqual([['sent-back', 'gate-failed', 'needs-person']]);
    expect(t.sent[0]!.events[1]).toMatchObject({ detail: 'Tests fail' });
  });

  it('merged: an agent archived because its work merged; archived for another reason says nothing', () => {
    const t = setup();
    t.svc.archived(agent('a', { status: 'done', archived: { at: 1, reason: 'merged', worktreeRemoved: false } }));
    t.svc.archived(agent('b', { status: 'done', archived: { at: 1, reason: 'completed', worktreeRemoved: false } }));
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.kinds()).toEqual([['merged']]);
  });
});
