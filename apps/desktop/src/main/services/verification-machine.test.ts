import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, AgentVerification, ChecksRun, ChecksRunCheck, Settings, UserMessage } from '@oide/protocol';
import { CPU_THRESHOLD, MACHINE_POLL_MS } from './check-run.js';
import { ENV_RETRY_DELAYS_MS, MAIN_MOVES_NOTE, QUIET_RETRY_MS, VerificationService, type GateEnd } from './verification.js';

/**
 * The gate on an overloaded machine (wiki verification.md › Overloaded machine): failures that look like
 * the machine are retried later without a round, and two agents failing the same test files raise one
 * line alarm. Several agents, fake checks, real (short) retry timers.
 */

// The retry timers (and the look at the CPU while a retry waits) are fake; the gate's async steps run on real immediates.
beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }));
afterEach(() => void vi.useRealTimers());

const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};

const FAILED: ChecksRunCheck[] = [{ id: 'test', name: 'pnpm test', status: 'failed', exitCode: 1 }];
const PASSED: ChecksRunCheck[] = [{ id: 'test', name: 'pnpm test', status: 'passed', exitCode: 0 }];

interface Result {
  state?: ChecksRun['state'];
  checks?: ChecksRunCheck[];
  environment?: ChecksRun['environment'];
  files?: string[];
  /** Why a cancelled run ended (ChecksService.endReason): a person's cancel or a refusal at start. */
  end?: { why: 'person' } | { why: 'refused'; message: string };
}

function harness(opts: { agents?: number; delays?: number[]; projects?: string[]; cpu?: () => number | undefined; limited?: Set<string> } = {}) {
  const n = opts.agents ?? 1;
  const settings = { agents: { verification: { checks: true, reviewer: false, maxRounds: 3, rerunFailedChecks: true } } } as unknown as Settings;
  const agents = new Map<string, AgentSummary>();
  for (let i = 1; i <= n; i++) {
    const id = `a${i}`;
    agents.set(id, { id, projectId: opts.projects?.[i - 1] ?? 'p1', title: `Agent ${i}`, status: 'ready-for-review', mode: 'auto', model: 'opus', workIn: 'worktree-from-main', branch: `oide/${id}`, worktreePath: `/wt/${id}` } as AgentSummary);
  }
  /** Per agent: the results of its next check runs, in order (the last one repeats). */
  const results = new Map<string, Result[]>();
  const lastFiles = new Map<string, string[]>();
  const lastEnd = new Map<string, NonNullable<Result['end']>>();
  const sent: Array<{ id: string; msg: UserMessage }> = [];
  const ends: Array<{ id: string; end: GateEnd }> = [];
  const listHeld: string[] = [];
  let now = 1000;

  const publish = (id: string, patch: Partial<AgentSummary>) => {
    const a = { ...agents.get(id)!, ...patch };
    agents.set(id, a);
    svc.noteSummary(a);
  };
  const setVerification = vi.fn((id: string, v: AgentVerification | undefined) => {
    const a = agents.get(id)!;
    if (v) agents.set(id, { ...a, verification: v });
    else {
      const { verification: _v, ...rest } = a;
      agents.set(id, rest as AgentSummary);
    }
    svc.noteSummary(agents.get(id)!);
  });
  const checks = {
    planned: vi.fn(async () => ({ run: true as const })),
    run: vi.fn(async (id: string) => {
      const list = results.get(id) ?? [{}];
      const r = list.length > 1 ? list.shift()! : list[0]!;
      lastFiles.set(id, r.files ?? []);
      if (r.end) lastEnd.set(id, r.end);
      else lastEnd.delete(id);
      publish(id, { checksRun: { state: r.state ?? 'done', trigger: 'submit', startedAt: 1, finishedAt: 2, checks: r.checks ?? PASSED, ...(r.environment ? { environment: r.environment } : {}) } });
    }),
    idle: vi.fn(async () => undefined),
    cancel: vi.fn(() => true),
    output: vi.fn(async () => ({ text: 'FAIL src/a.test.ts' })),
    failingFiles: vi.fn((id: string) => lastFiles.get(id) ?? []),
    endReason: vi.fn((id: string) => lastEnd.get(id)),
  };
  const submits = new Map<string, number>();
  const svc: VerificationService = new VerificationService({
    settings: { get: () => settings },
    agents: {
      get: (id) => agents.get(id),
      spec: () => undefined,
      list: () => [...agents.values()],
      send: async (id, msg) => void sent.push({ id, msg }),
      setVerification,
    },
    projects: { get: (id) => (id.startsWith('p') ? { path: `/repo/${id}`, trusted: true } : undefined) },
    checks,
    reviewer: { whyNot: () => undefined, start: vi.fn(async () => ({})), cancel: vi.fn(async () => undefined), onEnded: () => () => undefined },
    sendFeedback: () => true,
    // Each submit is new work (a fix changes the worktree): an unchanged one is a no-change answer.
    fingerprint: async (id) => `fp-${id}-${submits.get(id) ?? 0}`,
    notifyReady: (id, end) => void ends.push({ id, end }),
    notifyListHeld: (id) => void listHeld.push(id),
    now: () => now,
    ...(opts.limited ? { accountLimited: (id: string) => opts.limited!.has(id) } : {}),
    envRetryDelaysMs: opts.delays ?? [300, 300, 300],
    ...(opts.cpu ? { machine: { cpuLoad: opts.cpu } } : {}),
  });

  const submit = async (id: string) => {
    submits.set(id, (submits.get(id) ?? 0) + 1);
    svc.noteSubmitted(id);
    publish(id, { status: 'ready-for-review' });
    svc.noteTurnEnded(id);
    publish(id, {});
    await flush();
  };
  return {
    svc,
    checks,
    sent,
    ends,
    listHeld,
    submit,
    publish,
    ver: (id = 'a1') => agents.get(id)?.verification,
    results: (id: string, ...r: Result[]) => void results.set(id, r),
    advance: (ms: number) => void (now += ms),
  };
}

/** The next retry timer fires (the harness's delays are 300 ms). */
const waitRetry = async () => {
  await vi.advanceTimersByTimeAsync(300);
  await flush();
};

describe('VerificationService: overloaded machine (retries that are not a round)', () => {
  it('a cancelled gate run is retried on its own and never reaches the builder', async () => {
    const h = harness();
    h.results('a1', { state: 'cancelled' }, { checks: PASSED });
    await h.submit('a1');
    expect(h.ver()).toMatchObject({ state: 'checking', round: 0, retry: { attempt: 1 } });
    expect(h.checks.run).toHaveBeenCalledTimes(1);
    await waitRetry();
    expect(h.checks.run).toHaveBeenCalledTimes(2);
    expect(h.ver()).toMatchObject({ state: 'verified', round: 0, checks: 'passed' });
    expect(h.ver()?.retry).toBeUndefined();
    expect(h.sent).toEqual([]);
  });

  it('a timed-out (environment) run is retried, not sent; a code failure on the retry goes back as today', async () => {
    const h = harness();
    h.results('a1', { checks: [{ ...FAILED[0]!, status: 'timed-out' }], environment: 'timeout' }, { checks: FAILED });
    await h.submit('a1');
    expect(h.sent).toEqual([]);
    expect(h.ver()).toMatchObject({ state: 'checking', round: 0, checks: 'pending' });
    expect(h.ver()?.reason).toContain('hit their timeout');
    await waitRetry();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.msg).toMatchObject({ kind: 'check-failure', round: 1 });
    expect(h.ver()).toMatchObject({ state: 'fixing', round: 1 });
  });

  it('a setup that failed before the checks (`setup`: no check ran) is retried later, never sent to the builder', async () => {
    const h = harness();
    h.results('a1', { checks: [{ id: 'test', name: 'pnpm test', status: 'cancelled' }], environment: 'setup' }, { checks: PASSED });
    await h.submit('a1');
    expect(h.sent).toEqual([]);
    expect(h.ver()).toMatchObject({ state: 'checking', round: 0, checks: 'pending', retry: { attempt: 1 } });
    expect(h.ver()?.reason).toContain('installing the dependencies again first');
    await waitRetry();
    expect(h.checks.run).toHaveBeenCalledTimes(2);
    expect(h.ver()).toMatchObject({ state: 'verified', round: 0, checks: 'passed' });
    expect(h.sent).toEqual([]);
  });

  it('after 3 retries, a 4th failure that looks like the machine is handed over: still no round, nothing sent', async () => {
    const h = harness();
    h.results('a1', { checks: FAILED, environment: 'load-errors' });
    await h.submit('a1');
    for (let i = 1; i <= 3; i++) {
      expect(h.ver()).toMatchObject({ state: 'checking', retry: { attempt: i } });
      await waitRetry();
    }
    expect(h.checks.run).toHaveBeenCalledTimes(4);
    expect(h.ver()).toMatchObject({ state: 'failed', round: 0 });
    expect(h.ver()?.reason).toContain('4 times in a row');
    expect(h.sent).toEqual([]);
    expect(h.ends).toEqual([{ id: 'a1', end: expect.objectContaining({ outcome: 'failed' }) }]);
  });

  it('retries used up: not the branch\'s doing, so it comes back on its own when main moves', async () => {
    const h = harness();
    h.results('a1', { checks: FAILED, environment: 'load-errors' });
    await h.submit('a1');
    for (let i = 1; i <= 3; i++) await waitRetry();
    expect(h.ver()).toMatchObject({ state: 'failed', mainRetry: { cause: 'environment' } });
    expect(h.ver()!.mainRetry!.checks.length).toBeGreaterThan(0);
    expect(h.ver()?.reason).toContain(MAIN_MOVES_NOTE);
    expect(h.svc.wantsMainRetry('a1', 'sha-1')).toBe(true);
  });

  it('the retry waits 2, 5 then 15 minutes by default, and the reason says when', async () => {
    expect(ENV_RETRY_DELAYS_MS).toEqual([2 * 60_000, 5 * 60_000, 15 * 60_000]);
    const h = harness({ delays: [...ENV_RETRY_DELAYS_MS] });
    h.results('a1', { state: 'cancelled' });
    await h.submit('a1');
    expect(h.ver()).toMatchObject({ retry: { attempt: 1, at: 1000 + 2 * 60_000 } });
    expect(h.ver()?.reason).toContain('runs them again in 2 min');
    h.svc.dispose();
  });

  it('a real assertion failure is sent back as today, even on a busy machine', async () => {
    const h = harness();
    h.results('a1', { checks: FAILED, files: ['src/a.test.ts'] });
    await h.submit('a1');
    expect(h.sent).toHaveLength(1);
    expect(h.ver()).toMatchObject({ state: 'fixing', round: 1 });
  });

  it('a message from the person during the wait clears the gate; the retry never runs', async () => {
    const h = harness();
    h.results('a1', { state: 'cancelled' }, { checks: PASSED });
    await h.submit('a1');
    h.svc.noteUserAction('a1');
    await waitRetry();
    expect(h.checks.run).toHaveBeenCalledTimes(1);
    expect(h.ver()).toBeUndefined();
  });

  it("a person's Cancel in Review hands the work over as before: no retry, nothing sent", async () => {
    const h = harness();
    h.results('a1', { state: 'cancelled', end: { why: 'person' } }, { checks: PASSED });
    await h.submit('a1');
    expect(h.ver()).toMatchObject({ state: 'failed', round: 0, reason: 'The checks were cancelled in Review before they finished.' });
    expect(h.ver()?.retry).toBeUndefined();
    await waitRetry();
    expect(h.checks.run).toHaveBeenCalledTimes(1);
    expect(h.sent).toEqual([]);
    expect(h.ends).toEqual([{ id: 'a1', end: expect.objectContaining({ outcome: 'failed' }) }]);
  });

  it('a run refused at start (checks changed and not accepted) means its checks did not run: checks-missing, not retried as the machine', async () => {
    const h = harness();
    h.results('a1', { state: 'cancelled', end: { why: 'refused', message: "This project's checks changed. Accept them before they run." } });
    await h.submit('a1');
    expect(h.ver()).toMatchObject({ state: 'checks-missing', missing: 'not-run' });
    expect(h.ver()?.reason).toContain('did not run');
    expect(h.ver()?.retry).toBeUndefined();
    await waitRetry();
    expect(h.checks.run).toHaveBeenCalledTimes(1);
  });

  it('a list emptied while the run waited: the project declares no checks any more, so the pass goes on without them', async () => {
    const h = harness();
    h.results('a1', { state: 'cancelled', end: { why: 'refused', message: 'This project declares no checks (.oide/checks.json).' } });
    h.checks.run.mockImplementationOnce(async (id: string) => {
      h.checks.planned.mockResolvedValue({ run: false, reason: 'This project declares no checks (.oide/checks.json).' } as never);
      h.publish(id, { checksRun: { state: 'cancelled', trigger: 'submit', startedAt: 1, finishedAt: 2, checks: [] } });
      h.checks.endReason.mockReturnValue({ why: 'refused', message: 'This project declares no checks (.oide/checks.json).' });
    });
    await h.submit('a1');
    expect(h.checks.run).toHaveBeenCalledTimes(1);
    expect(h.ends).toEqual([{ id: 'a1', end: expect.objectContaining({ outcome: 'skipped' }) }]);
    expect(h.sent).toEqual([]);
  });

  it('runs waiting for a changed list raise one notice per project, again only after an accept', () => {
    const h = harness({ agents: 2 });
    h.svc.checksWaitForAccept('p1', 'a1');
    h.svc.checksWaitForAccept('p1', 'a2');
    expect(h.listHeld).toEqual(['a1']);
    h.svc.checksAccepted('p1');
    h.svc.checksWaitForAccept('p1', 'a2');
    expect(h.listHeld).toEqual(['a1', 'a2']);
    // Not a gate end: no card moves, nothing goes to the builder.
    expect(h.ends).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it('an agent stopped during the wait drops the gate', async () => {
    const h = harness();
    h.results('a1', { state: 'cancelled' });
    await h.submit('a1');
    h.publish('a1', { status: 'stopped' });
    await waitRetry();
    expect(h.checks.run).toHaveBeenCalledTimes(1);
  });
});

describe('VerificationService: one alarm for the line', () => {
  it('two agents failing the same files raise one line alarm; the second is held, not sent back', async () => {
    const h = harness({ agents: 3 });
    h.results('a1', { checks: FAILED, files: ['src/a.test.ts', 'src/b.test.ts'] });
    h.results('a2', { checks: FAILED, files: ['src/b.test.ts', 'src/c.test.ts'] });
    h.results('a3', { checks: FAILED, files: ['src/b.test.ts'] });
    await h.submit('a1');
    // Alone so far: sent back as usual.
    expect(h.sent.map((s) => s.id)).toEqual(['a1']);
    await h.submit('a2');
    expect(h.sent.map((s) => s.id)).toEqual(['a1']);
    expect(h.ver('a2')).toMatchObject({ state: 'failed', round: 0, line: { agents: 2, files: ['src/b.test.ts'] } });
    expect(h.ver('a2')?.reason).toContain('The line has a problem: same failures in 2 agents');
    // Held for the line, it comes back on its own when main moves (the agent that was sent back does not).
    expect(h.ver('a2')).toMatchObject({ mainRetry: { cause: 'line' } });
    expect(h.svc.wantsMainRetry('a2', 'sha-1')).toBe(true);
    const id = h.ver('a2')!.line!.id;
    expect(h.ends).toEqual([{ id: 'a2', end: expect.objectContaining({ outcome: 'failed', line: { agents: 2, raised: true } }) }]);
    // A third joins the same alarm: no second alarm, and the count goes up on the one already held.
    h.advance(10 * 60_000);
    await h.submit('a3');
    expect(h.ver('a3')).toMatchObject({ state: 'failed', line: { id, agents: 3 } });
    expect(h.ver('a2')?.line).toMatchObject({ id, agents: 3 });
    expect(h.ends.at(-1)).toEqual({ id: 'a3', end: expect.objectContaining({ line: { agents: 3, raised: false } }) });
    expect(h.sent.map((s) => s.id)).toEqual(['a1']);
  });

  it('different files, another project, or more than an hour apart: no alarm', async () => {
    const h = harness({ agents: 4, projects: ['p1', 'p1', 'p2', 'p1'] });
    h.results('a1', { checks: FAILED, files: ['src/a.test.ts'] });
    h.results('a2', { checks: FAILED, files: ['src/z.test.ts'] });
    h.results('a3', { checks: FAILED, files: ['src/a.test.ts'] });
    h.results('a4', { checks: FAILED, files: ['src/a.test.ts'] });
    await h.submit('a1');
    await h.submit('a2');
    await h.submit('a3');
    h.advance(61 * 60_000);
    await h.submit('a4');
    expect(h.sent.map((s) => s.id)).toEqual(['a1', 'a2', 'a3', 'a4']);
    for (const id of ['a1', 'a2', 'a3', 'a4']) expect(h.ver(id)?.line).toBeUndefined();
  });

  it('an agent that failed, then fixed it and passed, no longer counts: a real failure of another is sent back', async () => {
    const h = harness({ agents: 2 });
    h.results('a1', { checks: FAILED, files: ['src/a.test.ts'] }, { checks: PASSED });
    h.results('a2', { checks: FAILED, files: ['src/a.test.ts'] });
    await h.submit('a1');
    expect(h.sent.map((s) => s.id)).toEqual(['a1']);
    // a1 fixes it: its new submit passes.
    await h.submit('a1');
    expect(h.ver('a1')).toMatchObject({ state: 'verified' });
    h.advance(10 * 60_000);
    await h.submit('a2');
    expect(h.sent.map((s) => s.id)).toEqual(['a1', 'a2']);
    expect(h.ver('a2')).toMatchObject({ state: 'fixing', round: 1 });
    expect(h.ver('a2')?.line).toBeUndefined();
  });

  it('a new submit clears the earlier failure too, before its run says again', async () => {
    const h = harness({ agents: 2 });
    h.results('a1', { checks: FAILED, files: ['src/a.test.ts'] }, { state: 'cancelled' });
    h.results('a2', { checks: FAILED, files: ['src/a.test.ts'] });
    await h.submit('a1');
    // a1 submits its fix; its run is held (retry later), so it has said nothing new yet.
    await h.submit('a1');
    expect(h.ver('a1')).toMatchObject({ state: 'checking', retry: { attempt: 1 } });
    await h.submit('a2');
    expect(h.sent.map((s) => s.id)).toEqual(['a1', 'a2']);
    h.svc.dispose();
  });

  it('failures without test files (lint, typecheck) never raise one', async () => {
    const h = harness({ agents: 2 });
    h.results('a1', { checks: FAILED });
    h.results('a2', { checks: FAILED });
    await h.submit('a1');
    await h.submit('a2');
    expect(h.sent.map((s) => s.id)).toEqual(['a1', 'a2']);
  });

  it('environment failures do not count towards the line', async () => {
    const h = harness({ agents: 2 });
    h.results('a1', { checks: FAILED, environment: 'slow', files: ['src/a.test.ts'] }, { checks: PASSED });
    h.results('a2', { checks: FAILED, files: ['src/a.test.ts'] });
    await h.submit('a1');
    await h.submit('a2');
    expect(h.sent.map((s) => s.id)).toEqual(['a2']);
    expect(h.ver('a2')?.line).toBeUndefined();
    h.svc.dispose();
  });
});

describe('VerificationService: "Run their checks again" on a line alarm', () => {
  const FILES = ['src/a.test.ts'];
  /** a1 is sent back (the first to fail), a2.. are held for one alarm. Returns its id. */
  async function heldLine(h: ReturnType<typeof harness>, n: number): Promise<string> {
    for (let i = 1; i <= n; i++) {
      h.results(`a${i}`, { checks: FAILED, files: FILES });
      await h.submit(`a${i}`);
    }
    h.checks.run.mockClear();
    return h.ver('a2')!.line!.id;
  }
  const ran = (h: ReturnType<typeof harness>) => h.checks.run.mock.calls.map((c) => c[0]).sort();

  it('starts the gate for every held agent of that alarm and no other; one that passes is Verified and off the alarm', async () => {
    // p2 has an alarm of its own (a5 is sent back, a6 held).
    const h = harness({ agents: 6, projects: ['p1', 'p1', 'p1', 'p1', 'p2', 'p2'] });
    const id = await heldLine(h, 6);
    expect(h.ver('a6')!.line!.id).not.toBe(id);
    for (const a of ['a2', 'a3', 'a4', 'a6']) h.results(a, { checks: PASSED });
    expect(h.svc.rerunLine(id)).toEqual({ started: ['a2', 'a3', 'a4'], skipped: [] });
    // Said at once: checking, still on its alarm (the banner stays, busy).
    expect(h.ver('a2')).toMatchObject({ state: 'checking', line: { id } });
    await flush();
    expect(ran(h)).toEqual(['a2', 'a3', 'a4']);
    for (const a of ['a2', 'a3', 'a4']) {
      expect(h.ver(a)).toMatchObject({ state: 'verified', checks: 'passed' });
      expect(h.ver(a)?.line).toBeUndefined();
    }
    expect(h.ver('a1')).toMatchObject({ state: 'fixing' });
    expect(h.ver('a6')).toMatchObject({ state: 'failed' });
    expect(h.svc.endTrigger('a2')).toBe('line_rerun');
  });

  it('a second click while they run, or after they passed, starts nothing twice', async () => {
    const h = harness({ agents: 3 });
    const id = await heldLine(h, 3);
    for (const a of ['a2', 'a3']) h.results(a, { checks: PASSED });
    expect(h.svc.rerunLine(id).started).toEqual(['a2', 'a3']);
    expect(h.svc.rerunLine(id)).toEqual({ started: [], skipped: [] });
    await flush();
    expect(h.svc.rerunLine(id)).toEqual({ started: [], skipped: [] });
    await flush();
    expect(ran(h)).toEqual(['a2', 'a3']);
  });

  it('an agent that may not start is left as it was, with the reason; an unknown alarm starts nothing', async () => {
    const limited = new Set<string>();
    const h = harness({ agents: 7, limited });
    const id = await heldLine(h, 7);
    limited.add('a2');
    h.publish('a3', { mergeConflict: { files: ['x'] } as never });
    h.publish('a4', { prFix: { kind: 'ci' } as never });
    h.publish('a5', { budget: { over: { by: 'tokens' } } as never });
    h.publish('a6', { status: 'paused' });
    h.results('a7', { checks: PASSED });
    expect(h.svc.rerunLine('line-nope')).toEqual({ started: [], skipped: [] });
    expect(h.svc.rerunLine(id)).toEqual({
      started: ['a7'],
      skipped: [
        { agentId: 'a2', reason: 'limit' },
        { agentId: 'a3', reason: 'conflict' },
        { agentId: 'a4', reason: 'pr_fix' },
        { agentId: 'a5', reason: 'budget' },
        { agentId: 'a6', reason: 'busy' },
      ],
    });
    await flush();
    expect(ran(h)).toEqual(['a7']);
    expect(h.ver('a2')).toMatchObject({ state: 'failed', line: { id } });
    // The limit reset: the next click takes it.
    limited.clear();
    h.results('a2', { checks: PASSED });
    expect(h.svc.rerunLine(id).started).toEqual(['a2']);
    await flush();
    expect(h.ver('a2')).toMatchObject({ state: 'verified' });
  });

  it('still failing, hours later: held for the same alarm again, nothing sent and no second notice', async () => {
    const h = harness({ agents: 3 });
    const id = await heldLine(h, 3);
    const sent = h.sent.length;
    h.advance(3 * 60 * 60_000);
    h.svc.rerunLine(id);
    await flush();
    for (const a of ['a2', 'a3']) expect(h.ver(a)).toMatchObject({ state: 'failed', line: { id, agents: 2 } });
    expect(h.sent).toHaveLength(sent);
    expect(h.ends.slice(-2).every((e) => e.end.line?.raised === false)).toBe(true);
  });

  it('new work submitted during the rerun is no longer of the alarm', async () => {
    const h = harness({ agents: 2 });
    const id = await heldLine(h, 2);
    h.results('a2', { state: 'cancelled' });
    h.svc.rerunLine(id);
    await flush();
    expect(h.ver('a2')).toMatchObject({ state: 'checking', retry: { attempt: 1 }, line: { id } });
    await h.submit('a2');
    expect(h.ver('a2')?.state).toBe('checking');
    expect(h.ver('a2')?.line).toBeUndefined();
    h.svc.dispose();
  });
});

describe('VerificationService: a retry runs once the machine is quiet', () => {
  /** Advance the fake clock and let the gate's async steps run. */
  const after = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await flush();
  };

  it('on a machine quiet from then on, the retry runs after about 30 s, not 2 minutes', async () => {
    expect(QUIET_RETRY_MS).toBe(30_000);
    const cpu = vi.fn(() => 0.1);
    const h = harness({ delays: [...ENV_RETRY_DELAYS_MS], cpu });
    h.results('a1', { checks: [{ ...FAILED[0]!, status: 'timed-out' }], environment: 'timeout' }, { checks: PASSED });
    await h.submit('a1');
    // While it waits: checking, with the attempt and the latest time; nothing sent, no round.
    expect(h.ver()).toMatchObject({ state: 'checking', round: 0, checks: 'pending', retry: { attempt: 1, at: 1000 + 2 * 60_000 } });
    expect(h.ver()?.reason).toContain('oIDE runs them again when the machine is quiet, within 2 min');
    expect(h.sent).toEqual([]);
    // Never sooner than 30 s after the failed run ended, however quiet the machine is.
    await after(QUIET_RETRY_MS - MACHINE_POLL_MS);
    expect(h.checks.run).toHaveBeenCalledTimes(1);
    expect(h.ver()).toMatchObject({ state: 'checking', round: 0, retry: { attempt: 1 } });
    await after(MACHINE_POLL_MS);
    expect(h.checks.run).toHaveBeenCalledTimes(2);
    expect(h.ver()).toMatchObject({ state: 'verified', round: 0, checks: 'passed' });
    expect(h.sent).toEqual([]);
    // The look at the CPU stopped with the wait: no more samples, no third run when the 2 minutes are up.
    const looks = cpu.mock.calls.length;
    await after(2 * 60_000);
    expect(cpu.mock.calls.length).toBe(looks);
    expect(h.checks.run).toHaveBeenCalledTimes(2);
  });

  it('on a machine that stays busy: 2, then 5, then 15 minutes, and the fourth failure hands the work over', async () => {
    const h = harness({ delays: [...ENV_RETRY_DELAYS_MS], cpu: () => CPU_THRESHOLD + 0.05 });
    h.results('a1', { checks: FAILED, environment: 'load-errors' });
    await h.submit('a1');
    for (const [i, delay] of ENV_RETRY_DELAYS_MS.entries()) {
      expect(h.ver()).toMatchObject({ state: 'checking', round: 0, retry: { attempt: i + 1 } });
      await after(delay - 1000);
      expect(h.checks.run).toHaveBeenCalledTimes(i + 1);
      await after(1000);
      expect(h.checks.run).toHaveBeenCalledTimes(i + 2);
    }
    expect(h.ver()).toMatchObject({ state: 'failed', round: 0 });
    expect(h.ver()?.reason).toContain('4 times in a row');
    expect(h.sent).toEqual([]);
    await after(30 * 60_000);
    expect(h.checks.run).toHaveBeenCalledTimes(4);
  });

  it('the quiet time is in a row: a busy look, or a load not known yet, starts it again', async () => {
    // Quiet for 20 s, one busy look, quiet for 10 s, one look not known yet, then quiet.
    const looks = [0.1, 0.1, 0.1, 0.1, 0.95, 0.1, 0.1, undefined];
    const h = harness({ delays: [...ENV_RETRY_DELAYS_MS], cpu: () => (looks.length ? looks.shift() : 0.1) });
    h.results('a1', { state: 'cancelled' }, { checks: PASSED });
    await h.submit('a1');
    // The last look that was not quiet is at 40 s: the retry runs 30 s after it.
    await after(70_000 - 1000);
    expect(h.checks.run).toHaveBeenCalledTimes(1);
    await after(1000);
    expect(h.checks.run).toHaveBeenCalledTimes(2);
  });

  it('a new submit during the wait cancels it: no run starts from the cancelled wait', async () => {
    const h = harness({ delays: [...ENV_RETRY_DELAYS_MS], cpu: () => 0.1 });
    h.results('a1', { state: 'cancelled' }, { checks: PASSED });
    await h.submit('a1');
    await after(10_000);
    await h.submit('a1');
    expect(h.checks.run).toHaveBeenCalledTimes(2);
    expect(h.ver()).toMatchObject({ state: 'verified' });
    await after(3 * 60_000);
    expect(h.checks.run).toHaveBeenCalledTimes(2);
  });

  it("a person's message during the wait stops the look at the CPU too", async () => {
    const cpu = vi.fn(() => 0.1);
    const h = harness({ delays: [...ENV_RETRY_DELAYS_MS], cpu });
    h.results('a1', { state: 'cancelled' }, { checks: PASSED });
    await h.submit('a1');
    h.svc.noteUserAction('a1');
    const looks = cpu.mock.calls.length;
    await after(3 * 60_000);
    expect(cpu.mock.calls.length).toBe(looks);
    expect(h.checks.run).toHaveBeenCalledTimes(1);
    expect(h.ver()).toBeUndefined();
  });

  it('a CPU sampler that throws counts as busy: the retry still runs when its wait is over', async () => {
    const h = harness({ delays: [...ENV_RETRY_DELAYS_MS], cpu: () => { throw new Error('os.cpus failed'); } });
    h.results('a1', { state: 'cancelled' }, { checks: PASSED });
    await h.submit('a1');
    await after(2 * 60_000 - 1000);
    expect(h.checks.run).toHaveBeenCalledTimes(1);
    await after(1000);
    expect(h.checks.run).toHaveBeenCalledTimes(2);
  });
});
