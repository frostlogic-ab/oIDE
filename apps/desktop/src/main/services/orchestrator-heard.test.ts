import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HeardEventsNotice, ORCHESTRATOR_KEPT_LIMITS, type AgentSummary, type OrchestratorAnnounceScope, type UserMessage } from '@oide/protocol';
import { oideNoticeText } from '@oide/agent-core';
import { openStore } from '@oide/store';
import type { AutopilotSwitches } from './autopilot.js';
import { JOB_END_HOLD_MS } from './job-end-hold.js';
import { ORCHESTRATOR_FOLLOWED_KEY, ORCHESTRATOR_HANDED_OFF_KEY, OrchestratorHandedOff } from './orchestrator-handed-off.js';
import { BATCH_MS, BUSY_GAP_MS, OrchestratorHeardService, type OrchestratorHeardDeps } from './orchestrator-heard.js';

const agent = (id: string, patch: Partial<AgentSummary> = {}): AgentSummary => ({ id, title: `Agent ${id}`, projectId: 'p1', status: 'running', createdAt: 0, ...patch }) as AgentSummary;

/** `scope` defaults to `all` here: every event goes out, which is what batching, pausing and the rest are tested with. */
function setup(o: { scope?: OrchestratorAnnounceScope; store?: ReturnType<typeof openStore>; enabled?: boolean; busy?: boolean; delivery?: 'now' | 'held' | 'woke' | 'off'; gateHolds?: boolean; autopilot?: () => AutopilotSwitches | undefined } = {}) {
  const store = o.store ?? openStore(':memory:');
  const handedOff = new OrchestratorHandedOff({ kv: store.ui.kv });
  const state = { scope: o.scope ?? ('all' as OrchestratorAnnounceScope), enabled: o.enabled ?? true, busy: o.busy ?? false, delivery: o.delivery ?? 'woke', gateHolds: o.gateHolds ?? false, pausedUntil: 0 };
  const boardsOf: Record<string, string[]> = {};
  const sent: HeardEventsNotice[] = [];
  const tracked: unknown[] = [];
  const deps: OrchestratorHeardDeps = {
    enabled: () => state.enabled,
    scope: () => state.scope,
    handedOff,
    boardsOf: (id) => boardsOf[id] ?? [],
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
  return { svc, sent, tracked, state, turn, kinds, handedOff, boardsOf, store };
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

describe('OrchestratorHeardService: a locked Vault', () => {
  it('is told at once: who waits longest and how many more, never what they asked for', () => {
    const t = setup();
    const waiting = ['a', 'b', 'c'].map((id) => agent(id, { status: 'turn-ended', vaultWait: { since: 1, locked: true, noAnswer: true } }));
    t.svc.vaultLocked(waiting);
    expect(t.sent[0]!.events).toEqual([expect.objectContaining({ kind: 'vault-locked', agent: expect.objectContaining({ agentId: 'a' }), detail: '2 more agents wait for it too' })]);
    t.svc.vaultLocked(waiting.slice(0, 1));
    expect(t.sent[1]!.events[0]).not.toHaveProperty('detail');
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

describe('OrchestratorHeardService: told now, or kept for the next message', () => {
  const merged = (id: string) => agent(id, { status: 'done', archived: { at: 1, reason: 'merged', worktreeRemoved: false } });
  const prompt: Partial<AgentSummary> = { status: 'needs-permission', pendingPermission: { requestId: 'r1', toolName: 'Bash', input: {}, summary: 'Run npm install' } as never };
  const fixing: Partial<AgentSummary> = { verification: { state: 'fixing', fixing: 'checks' } as never };
  /** Every routine step of one builder, from its submit to its merge. */
  const routine = (t: ReturnType<typeof setup>, id: string) => {
    t.turn(id, { status: 'ready-for-review' });
    t.svc.observe(agent(id, fixing));
    t.svc.gateEnded(id, { outcome: 'verified' }, agent(id));
    t.svc.archived(merged(id));
    vi.advanceTimersByTime(BATCH_MS);
  };

  it('routine steps of an Autopilot builder deliver nothing and are kept, a merge and a verdict included', () => {
    const t = setup({ scope: 'needed' });
    routine(t, 'builder');
    vi.advanceTimersByTime(BUSY_GAP_MS);
    expect(t.sent).toEqual([]);
    expect(t.tracked).toEqual([]);
    expect(t.svc.kept().block).toContain('1 finished a turn, 1 sent back by the gate to fix, 1 Verified, 1 merged. Newest first: "Agent builder" merged.');
  });

  it('the same steps of an agent the orchestrator started are delivered, its merge last; then its id goes', () => {
    const t = setup({ scope: 'needed' });
    t.handedOff.add('mine');
    routine(t, 'mine');
    expect(t.kinds()).toEqual([['finished', 'sent-back', 'verified', 'merged']]);
    expect(t.svc.kept().block).toBeUndefined();
    expect(t.handedOff.has('mine')).toBe(false);
    expect(t.store.ui.kv.get(ORCHESTRATOR_HANDED_OFF_KEY)).toEqual([]);
  });

  it('a permission prompt, a failure, a failed gate, human paths and red CI are delivered for any agent', () => {
    const t = setup({ scope: 'needed' });
    t.turn('a', prompt);
    t.turn('b', { status: 'error', error: 'CLI exited' });
    t.svc.gateEnded('c', { outcome: 'failed', message: 'Tests fail' }, agent('c'));
    t.svc.gateEnded('d', { outcome: 'needs-person' }, agent('d'));
    t.svc.mainCiFailing('p1', 'CI');
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.kinds()).toEqual([['needs-permission'], ['failed', 'gate-failed', 'needs-person', 'main-ci-failing']]);
    expect(t.svc.kept().block).toBeUndefined();
  });

  it('`all` delivers everything and keeps nothing', () => {
    const t = setup({ scope: 'all' });
    routine(t, 'builder');
    expect(t.kinds()).toEqual([['finished', 'sent-back', 'verified', 'merged']]);
    expect(t.svc.kept().block).toBeUndefined();
  });

  it('the handed-off list survives a new instance on the same store; archived or removed, an id goes', () => {
    const store = openStore(':memory:');
    const before = setup({ scope: 'needed', store });
    for (const id of ['a', 'b', 'c']) before.handedOff.add(id);
    before.svc.dispose();

    const t = setup({ scope: 'needed', store });
    t.turn('a', { status: 'ready-for-review' });
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.kinds()).toEqual([['finished']]);
    t.svc.forget('b');
    t.svc.archived(agent('c', { status: 'done', archived: { at: 1, reason: 'completed', worktreeRemoved: false } }));
    expect(store.ui.kv.get(ORCHESTRATOR_HANDED_OFF_KEY)).toEqual(['a']);
    t.svc.archived(merged('a'));
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.kinds()).toEqual([['finished'], ['merged']]);
    expect(setup({ store }).handedOff.has('a')).toBe(false);
  });

  it('a followed board delivers every step of the agents on it, also one that started later; off, they are kept again', () => {
    const t = setup({ scope: 'needed' });
    t.boardsOf.early = ['b1'];
    t.handedOff.follow({ kind: 'board', id: 'b1' });
    routine(t, 'early');
    expect(t.kinds()).toEqual([['finished', 'sent-back', 'verified', 'merged']]);
    // Started after the follow, and the triage agent: covered by the board, not by an id of their own.
    t.boardsOf.later = ['b0', 'b1'];
    t.svc.archived(merged('later'));
    t.boardsOf.triage = ['b1'];
    t.turn('triage', { status: 'turn-ended' });
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.kinds()).toEqual([['finished', 'sent-back', 'verified', 'merged'], ['merged', 'finished']]);
    // The board stays followed after its agents merged; an agent on another board is kept.
    t.boardsOf.other = ['b2'];
    t.svc.archived(merged('other'));
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent).toHaveLength(2);
    expect(t.svc.kept().block).toContain('"Agent other" merged');

    t.handedOff.dropBoard('b1');
    t.boardsOf.last = ['b1'];
    t.svc.archived(merged('last'));
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.sent).toHaveLength(2);
    expect(t.svc.kept().block).toContain('"Agent last" merged');
  });

  it('a followed agent is told to its merge, then leaves the list', () => {
    const t = setup({ scope: 'needed' });
    t.handedOff.follow({ kind: 'agent', id: 'a' });
    t.svc.archived(merged('a'));
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.kinds()).toEqual([['merged']]);
    expect(t.handedOff.followed()).toEqual([]);
  });

  it('what is followed survives a new instance on the same store, and so does letting it go', () => {
    const store = openStore(':memory:');
    const before = setup({ scope: 'needed', store });
    before.handedOff.follow({ kind: 'board', id: 'b1' });
    before.handedOff.follow({ kind: 'agent', id: 'a' });
    before.svc.dispose();

    const t = setup({ scope: 'needed', store });
    expect(t.handedOff.followed()).toEqual([{ kind: 'board', id: 'b1' }, { kind: 'agent', id: 'a' }]);
    t.boardsOf.b = ['b1'];
    t.svc.archived(merged('a'));
    t.svc.archived(merged('b'));
    vi.advanceTimersByTime(BATCH_MS);
    expect(t.kinds()).toEqual([['merged', 'merged']]);
    expect(store.ui.kv.get(ORCHESTRATOR_FOLLOWED_KEY)).toEqual([{ kind: 'board', id: 'b1' }]);
    t.handedOff.dropBoard('b1');
    expect(setup({ store }).handedOff.followed()).toEqual([]);
  });

  it('kept events stay until they were sent; one that comes meanwhile waits for the message after', () => {
    const t = setup({ scope: 'needed' });
    t.turn('a', { status: 'done' });
    const first = t.svc.kept();
    expect(t.svc.kept().block).toBe(first.block);
    t.turn('b', { status: 'done' });
    first.sent();
    const second = t.svc.kept().block;
    expect(second).toContain('"Agent b"');
    expect(second).not.toContain('"Agent a"');
  });

  it('keeps the newest 20, counts the older ones and stays within its limit', () => {
    const t = setup({ scope: 'needed' });
    for (let i = 0; i < 30; i++) t.turn(`a${i}`, { status: 'done', title: `${i} ${'x'.repeat(200)}` });
    const kept = t.svc.kept();
    expect(kept.block).toContain(': 20 finished a turn, 10 older not listed. Newest first: "29 x');
    expect(kept.block!.length).toBeLessThanOrEqual(ORCHESTRATOR_KEPT_LIMITS.text);
    kept.sent();
    t.turn('b', { status: 'done' });
    expect(t.svc.kept().block).toContain(': 1 finished a turn. ');
  });

  it('a pause of notifications holds the kept events too; the switch off drops them', () => {
    const t = setup({ scope: 'needed' });
    t.turn('a', { status: 'done' });
    t.state.pausedUntil = Date.now() + 60_000;
    const paused = t.svc.kept();
    expect(paused.block).toBeUndefined();
    paused.sent();
    vi.advanceTimersByTime(60_000);
    expect(t.svc.kept().block).toContain('"Agent a"');

    t.state.enabled = false;
    t.svc.settingsChanged();
    t.turn('b', { status: 'done' });
    t.state.enabled = true;
    expect(t.svc.kept().block).toBeUndefined();
  });
});
