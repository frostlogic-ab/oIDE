import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HeardEventsNotice, type AgentSummary, type UserMessage } from '@oide/protocol';
import { oideNoticeText } from '@oide/agent-core';
import type { AutopilotSwitches } from './autopilot.js';
import { JOB_END_HOLD_MS } from './job-end-hold.js';
import { BATCH_MS, BUSY_GAP_MS, OrchestratorHeardService, type OrchestratorHeardDeps } from './orchestrator-heard.js';

const agent = (id: string, patch: Partial<AgentSummary> = {}): AgentSummary => ({ id, title: `Agent ${id}`, projectId: 'p1', status: 'running', createdAt: 0, ...patch }) as AgentSummary;

function setup(o: { enabled?: boolean; busy?: boolean; delivery?: 'now' | 'held' | 'woke' | 'off'; gateHolds?: boolean; autopilot?: () => AutopilotSwitches | undefined } = {}) {
  const state = { enabled: o.enabled ?? true, busy: o.busy ?? false, delivery: o.delivery ?? 'woke', gateHolds: o.gateHolds ?? false, pausedUntil: 0 };
  const sent: HeardEventsNotice[] = [];
  const tracked: unknown[] = [];
  const deps: OrchestratorHeardDeps = {
    enabled: () => state.enabled,
    deliver: (m: UserMessage) => {
      if (state.delivery !== 'off') sent.push(m as HeardEventsNotice);
      return state.delivery;
    },
    busy: () => state.busy,
    pausedUntil: () => state.pausedUntil,
    ignored: (id) => id === 'orch' || id === 'rev',
    gateHolds: () => state.gateHolds,
    projectName: () => 'shop',
    ...(o.autopilot ? { autopilot: o.autopilot } : {}),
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

describe('OrchestratorHeardService: waiting on a job (ADR 0064)', () => {
  const LONG = JOB_END_HOLD_MS + BUSY_GAP_MS;

  it('a turn that leaves a command running says nothing', () => {
    const t = setup();
    t.turn('a', { status: 'waiting-on-job' });
    vi.advanceTimersByTime(LONG);
    expect(t.sent).toEqual([]);
  });

  it('the command ends and the CLI wakes the agent within 5 s: nothing', () => {
    const t = setup();
    t.turn('a', { status: 'waiting-on-job' });
    t.svc.observe(agent('a', { status: 'turn-ended' }));
    vi.advanceTimersByTime(JOB_END_HOLD_MS - 1);
    t.svc.observe(agent('a'));
    vi.advanceTimersByTime(LONG);
    expect(t.sent).toEqual([]);
  });

  it('the command ends and nothing wakes the agent: one finished; none for an agent that left the Wall', () => {
    const t = setup();
    for (const id of ['a', 'gone']) {
      t.turn(id, { status: 'waiting-on-job' });
      t.svc.observe(agent(id, { status: 'turn-ended', lastMessage: 'Publishing.' }));
    }
    t.svc.forget('gone');
    // Another summary with the same status changes nothing.
    t.svc.observe(agent('a', { status: 'turn-ended', lastMessage: 'Publishing.' }));
    vi.advanceTimersByTime(LONG);
    expect(t.kinds()).toEqual([['finished']]);
    expect(t.sent[0]!.events[0]).toMatchObject({ agent: { agentId: 'a' }, ended: 'turn-ended', detail: 'Publishing.' });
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

describe('OrchestratorHeardService: notifications paused', () => {
  const HOUR = 3_600_000;
  const prompt = (requestId: string): Partial<AgentSummary> => ({ status: 'needs-permission', pendingPermission: { requestId, toolName: 'Bash', input: {}, summary: `Run ${requestId}` } as never });
  const pause = (t: ReturnType<typeof setup>, ms: number) => {
    t.state.pausedUntil = ms ? Date.now() + ms : 0;
    t.svc.settingsChanged();
  };

  it('holds a finished agent and a permission prompt; Resume sends them as one notice, in order', () => {
    const t = setup();
    pause(t, HOUR);
    t.turn('a', { status: 'done' });
    vi.advanceTimersByTime(BUSY_GAP_MS);
    t.turn('b', prompt('r1'));
    vi.advanceTimersByTime(BUSY_GAP_MS);
    t.turn('c', { status: 'error', error: 'CLI exited' });
    t.svc.orchestratorChanged();
    vi.advanceTimersByTime(BUSY_GAP_MS);
    expect(t.sent).toEqual([]);

    pause(t, 0);
    expect(t.kinds()).toEqual([['finished', 'needs-permission', 'failed']]);
    expect(JSON.stringify(t.sent)).not.toContain('requestId');
    expect(t.tracked).toEqual([{ events: 3, needs_you: true, delivery: 'woke' }]);
    vi.advanceTimersByTime(HOUR * 2);
    expect(t.sent).toHaveLength(1);
  });

  it('the end time passing sends the notice with no settings change', () => {
    const t = setup();
    pause(t, HOUR);
    t.turn('a', { status: 'done' });
    t.turn('b', prompt('r1'));
    vi.advanceTimersByTime(HOUR - 1);
    expect(t.sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(t.kinds()).toEqual([['finished', 'needs-permission']]);
  });

  it('a longer pause set during a pause holds the events until the new end', () => {
    const t = setup();
    pause(t, HOUR);
    t.turn('a', { status: 'done' });
    vi.advanceTimersByTime(HOUR / 2);
    pause(t, 4 * HOUR);
    vi.advanceTimersByTime(4 * HOUR - 1);
    expect(t.sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(t.kinds()).toEqual([['finished']]);
  });

  it('a pause longer than a timer can wait still holds until its end', () => {
    const t = setup();
    const long = 2 ** 31 + HOUR;
    pause(t, long);
    t.turn('b', prompt('r1'));
    vi.advanceTimersByTime(long - 1);
    expect(t.sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(t.kinds()).toEqual([['needs-permission']]);
  });

  it('a prompt answered during the pause is left out, one that still waits is told', () => {
    const t = setup();
    pause(t, HOUR);
    t.turn('a', prompt('r1'));
    t.svc.observe(agent('a'));
    // Answered one prompt, waits on another.
    t.turn('b', prompt('r2'));
    t.svc.observe(agent('b', prompt('r3')));
    // Its agent was removed.
    t.turn('c', prompt('r4'));
    t.svc.forget('c');
    pause(t, 0);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.events.map((e) => e.detail)).toEqual(['Run r3']);
  });

  it('every held prompt answered: nothing is sent', () => {
    const t = setup();
    pause(t, HOUR);
    t.turn('a', prompt('r1'));
    t.svc.observe(agent('a'));
    pause(t, 0);
    vi.advanceTimersByTime(HOUR);
    expect(t.sent).toEqual([]);
    expect(t.svc.waiting).toEqual([]);
  });

  it('only the newest 20 are held', () => {
    const t = setup();
    pause(t, HOUR);
    for (let i = 0; i < 30; i++) t.turn(`a${i}`, { status: 'done' });
    pause(t, 0);
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.events).toHaveLength(20);
    expect(t.sent[0]!.events[0]).toMatchObject({ agent: { agentId: 'a10' } });
  });

  it('the switch off wins: nothing is kept, also when it goes off during the pause', () => {
    const t = setup({ enabled: false });
    pause(t, HOUR);
    t.turn('a', prompt('r1'));
    pause(t, 0);
    expect(t.sent).toEqual([]);

    t.state.enabled = true;
    pause(t, HOUR);
    t.turn('b', { status: 'done' });
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.svc.waiting).toHaveLength(1);
    t.state.enabled = false;
    t.svc.settingsChanged();
    expect(t.svc.waiting).toEqual([]);
    t.state.enabled = true;
    pause(t, 0);
    vi.advanceTimersByTime(HOUR);
    expect(t.sent).toEqual([]);
  });

  it('a settings change outside a pause does not cut the 3 s batch short', () => {
    const t = setup();
    t.turn('a', { status: 'done' });
    t.svc.settingsChanged();
    expect(t.sent).toEqual([]);
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent).toHaveLength(1);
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

describe('OrchestratorHeardService: how Autopilot stands', () => {
  it('is read when the notice is sent, not when the event happened', () => {
    const now: AutopilotSwitches = { paused: false, boards: [] };
    const t = setup({ autopilot: () => now });
    t.turn('a', { status: 'done' });
    vi.advanceTimersByTime(1_000);
    now.boards = [{ boardId: 'b1', title: 'Backlog', projectId: 'p1' }];
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.autopilot).toEqual({ at: 1_000_000 + BATCH_MS, paused: false, boards: [{ boardId: 'b1', title: 'Backlog', project: 'shop' }], more: 0 });
    expect(HeardEventsNotice.parse(t.sent[0])).toEqual(t.sent[0]);

    now.paused = true;
    t.turn('b', { status: 'done' });
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent[1]!.autopilot).toMatchObject({ paused: true });
  });

  it("a triage agent's finished turn names the board as on", () => {
    const t = setup({ autopilot: () => ({ paused: false, boards: [{ boardId: 'b1', title: 'Backlog', projectId: 'p1', hold: { reason: 'triaging' } }] }) });
    t.turn('triage', { status: 'has-question', artifactId: 'b1', boardTriage: true, lastMessage: '20 approved cards passed triage' });
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent[0]!.events).toMatchObject([{ kind: 'finished', detail: '20 approved cards passed triage' }]);
    expect(t.sent[0]!.autopilot).toMatchObject({ paused: false, boards: [{ title: 'Backlog', project: 'shop', hold: { reason: 'triaging' } }] });
  });

  it('names at most 10 boards and counts the rest', () => {
    const boards = Array.from({ length: 13 }, (_, i) => ({ boardId: `b${i}`, title: `Board ${i}` }));
    const t = setup({ autopilot: () => ({ paused: false, boards }) });
    t.turn('a', { status: 'done' });
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent[0]!.autopilot!.boards).toHaveLength(10);
    expect(t.sent[0]!.autopilot!.more).toBe(3);
  });

  it('when it cannot be read, the notice still goes out, without it', () => {
    const t = setup({
      autopilot: () => {
        throw new Error('database is locked');
      },
    });
    t.turn('a', { status: 'done' });
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.kinds()).toEqual([['finished']]);
    expect(t.sent[0]).not.toHaveProperty('autopilot');
  });
});
