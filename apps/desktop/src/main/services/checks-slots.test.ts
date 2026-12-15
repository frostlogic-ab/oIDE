import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentSummary, AutopilotBoardStatus, AutopilotStatus, ProjectCheck } from '@oide/protocol';
import { defaultSettings } from '@oide/store';
import { checksHash, ChecksService, type GateBatcher } from './checks.js';
import { gateSignals } from './gate-batch-signals.js';
import { GateBatchService } from './gate-batch.js';
import { HOLD_MAX_MS } from './gate-batch-plan.js';

/**
 * Who gets a free check slot, and what feeds the planner (ADR 0050 amendment 2026-12-11): the real ChecksService and
 * GateBatchService with a fake supervisor, Autopilot status and check command, over several projects.
 */

const dirs: string[] = [];
const services: ChecksService[] = [];
afterEach(async () => {
  for (const s of services.splice(0)) await s.dispose();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'oide-slots-'));
  dirs.push(d);
  return d;
};

const CHECKS: ProjectCheck[] = [{ id: 'test', name: 'Test', command: 'TEST', timeoutSec: 60 }];
/** A fast check before the slow one: a gate run takes it alone before it may join a batch. */
const TWO: ProjectCheck[] = [{ id: 'lint', name: 'Lint', command: 'LINT', timeoutSec: 60 }, ...CHECKS];
const LOOK = 10;
/** Generous: the machine that runs this may be busy. */
const WAIT = { timeout: 15_000 };

const agent = (id: string, projectId: string, over: Partial<AgentSummary> = {}): AgentSummary =>
  ({ id, projectId, title: id, status: 'running', mode: 'auto', model: 'opus', workIn: 'worktree-from-main', branch: `oide/${id}`, baseRef: 'main', ...over }) as AgentSummary;
const board = (projectId: string, over: Partial<AutopilotBoardStatus> = {}): AutopilotBoardStatus =>
  ({ boardId: `b-${projectId}`, projectId, enabled: true, eligible: 0, waiting: 0, unapproved: 0, running: 0, startsToday: 0, ...over });

function setup(opts: { maxConcurrent?: number; batching?: boolean; checks?: ProjectCheck[] } = {}) {
  const list = opts.checks ?? CHECKS;
  const root = temp();
  const agents = new Map<string, AgentSummary>();
  const autopilot: AutopilotStatus = { paused: false, boards: [] };
  const settings = defaultSettings();
  settings.agents.maxRunning = 6;
  const kv = new Map<string, unknown>();
  const kvApi = { get: <T>(k: string) => kv.get(k) as T | undefined, set: (k: string, v: unknown) => void kv.set(k, v), delete: (k: string) => kv.delete(k) };
  for (const p of ['p1', 'p2', 'p3']) kv.set(`checks:accepted:${p}`, checksHash(list));
  let clock = 1_800_000_000_000;
  /** What took a slot, in order: an agent id, or a batch's members joined by "+". */
  const started: string[] = [];
  const ends = new Map<string, () => void>();
  const until = (name: string, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      started.push(name);
      ends.set(name, resolve);
      signal?.addEventListener('abort', () => resolve(), { once: true });
    });

  const batcher = new GateBatchService({
    settings: () => settings,
    kv: kvApi,
    agent: (id) => agents.get(id),
    agents: () => [...agents.values()],
    autopilot: () => autopilot,
    agentsRunning: () => [...agents.values()].filter((a) => a.status === 'running').length,
    list: (id) => svc.forProject(id),
    check: async (_p, sha, signal) => {
      await until(sha, signal);
      return { state: signal.aborted ? 'cancelled' : 'passed', checks: [], rows: [{ row: { id: 'test', name: 'Test', status: 'passed' }, output: { text: 'ok', truncated: false } }] } as never;
    },
    supported: async () => true,
    target: async () => 'main',
    stack: async (id, o) => ({ ok: true, pinned: id, sha: `${o.onto}+${id}` }),
    fingerprint: async () => 'fp',
    needsPerson: async () => false,
    now: () => clock,
  });

  const svc: ChecksService = new ChecksService({
    userDataDir: join(root, 'user-data'),
    kv: kvApi,
    settings: { get: () => settings, forProject: async () => ({ checks: list, errors: [] }) },
    projects: { get: (id) => ({ id, name: id, path: join(root, id), trusted: true, createdAt: 0 }) },
    agents: {
      get: (id) => agents.get(id),
      setChecksRun: (id, r) => {
        const a = agents.get(id);
        if (a && r) a.checksRun = r;
      },
    },
    runCommand: (async (cwd: string, command: string, o?: { signal?: AbortSignal }) => {
      const id = [...agents.values()].find((a) => a.worktreePath === cwd)!.id;
      await until(command === 'LINT' ? `${id}:fast` : id, o?.signal);
      return { exitCode: 0, signal: null };
    }) as never,
    fingerprint: async () => 'fp',
    mainFile: async () => undefined,
    defaultInstall: async () => undefined,
    ...(opts.batching === false ? {} : { batches: batcher as GateBatcher }),
    maxConcurrent: opts.maxConcurrent ?? 1,
    machinePollMs: LOOK,
    now: () => clock,
  });
  services.push(svc);

  const add = (id: string, projectId: string, over: Partial<AgentSummary> = {}) => {
    const a = agent(id, projectId, { worktreePath: temp(), ...over });
    agents.set(id, a);
    return a;
  };
  /** The agent submitted: its gate run joins the queue. */
  const submit = async (id: string, projectId: string) => {
    add(id, projectId, { status: 'ready-for-review', review: { agentId: id, summary: '', checks: [], submittedAt: ++clock } } as Partial<AgentSummary>);
    await svc.run(id, 'submit', { rerunFailed: false });
  };
  /** A person's click on Run checks. */
  const manual = async (id: string, projectId: string) => {
    add(id, projectId, { status: 'ready-for-review' });
    await svc.run(id, 'manual');
  };
  const took = (n: number) => vi.waitFor(() => expect(started.length).toBeGreaterThanOrEqual(n), WAIT);
  /** End what runs now and wait for what takes the slot next. */
  const next = async () => {
    const n = started.length;
    ends.get(started.at(-1)!)!();
    await took(n + 1);
    return started.at(-1);
  };
  const looks = (n = 5) => new Promise((r) => setTimeout(r, n * LOOK));
  const idle = (id: string) => (agents.get(id)!.status = 'idle' as AgentSummary['status']);
  return { agents, autopilot, kv, svc, started, add, submit, manual, took, next, looks, idle, tick: (ms: number) => (clock += ms), now: () => clock };
}

describe('what feeds the planner (gate batches, ADR 0050)', { timeout: 30_000 }, () => {
  it('three builders at work and one submission waiting: the free slot is held, at most 3 min; then the run starts alone', async () => {
    const t = setup();
    for (const id of ['b1', 'b2', 'b3']) t.add(id, 'p1');
    await t.submit('a1', 'p1');
    const submitted = t.now();
    await t.looks();
    expect(t.started).toEqual([]);
    expect(t.agents.get('a1')!.checksRun).toMatchObject({ state: 'queued', waiting: 'batch', waitingUntil: submitted + HOLD_MAX_MS });
    // For the UI: "waiting up to 3 min for 3 more submissions".
    expect(t.svc.gatePlan('p1')).toEqual({ state: 'hold', until: submitted + HOLD_MAX_MS, more: 3, waiting: 1, at: submitted });
    t.tick(HOLD_MAX_MS);
    await t.took(1);
    expect(t.started).toEqual(['a1']);
    expect(t.svc.gatePlan('p1')).toMatchObject({ state: 'alone' });
  });

  it("a quarter of the project's typical run bounds the hold when that is shorter", async () => {
    const t = setup();
    t.kv.set('checks:typical:p1', { test: [80_000, 80_000, 80_000] });
    t.kv.set('checks:typical:p2', { test: [9_000_000, 9_000_000, 9_000_000] });
    t.add('b1', 'p1');
    await t.submit('a1', 'p1');
    expect(t.svc.gatePlan('p1')).toMatchObject({ state: 'hold', until: t.now() + 20_000 });
  });

  it('the hold ends as soon as nobody is at work', async () => {
    const t = setup();
    t.add('b1', 'p1');
    await t.submit('a1', 'p1');
    await t.looks();
    expect(t.started).toEqual([]);
    t.idle('b1');
    await t.took(1);
    expect(t.started).toEqual(['a1']);
  });

  it('no builders and no cards: the one submission starts at once', async () => {
    const t = setup();
    t.autopilot.boards = [board('p1', { eligible: 0 })];
    await t.submit('a1', 'p1');
    await t.took(1);
    expect(t.started).toEqual(['a1']);
    expect(t.svc.gatePlan('p1')).toMatchObject({ state: 'alone' });
  });

  it("the project's own eligible cards hold the slot, on every board of the project", async () => {
    const t = setup();
    t.autopilot.boards = [board('p1', { eligible: 1 }), board('p1', { boardId: 'other', eligible: 1, holding: 'no_slot' })];
    await t.submit('a1', 'p1');
    await t.looks();
    expect(t.started).toEqual([]);
    expect(t.svc.gatePlan('p1')).toMatchObject({ state: 'hold', more: 2 });
  });

  it("another project's eligible cards do not make this project wait, but lower the agent slots in the planner's input", async () => {
    const t = setup();
    t.autopilot.boards = [board('p2', { eligible: 4 })];
    await t.submit('a1', 'p1');
    await t.took(1);
    expect(t.started).toEqual(['a1']);

    const at = (boards: AutopilotBoardStatus[], agents: AgentSummary[] = [], running = 0) => gateSignals('p1', { agents, autopilot: { paused: false, boards }, maxRunning: 6, running });
    expect(at([board('p1', { eligible: 2 })])).toEqual({ buildersWorking: 0, cardsEligible: 2, agentSlots: 6 });
    expect(at([board('p1', { eligible: 2 }), board('p2', { eligible: 4 })])).toEqual({ buildersWorking: 0, cardsEligible: 2, agentSlots: 2 });
    expect(at([board('p1', { eligible: 2 }), board('p2', { eligible: 4 }), board('p3', { eligible: 9 })], [], 1)).toMatchObject({ cardsEligible: 2, agentSlots: 0 });
  });

  it('counts builders only, and cards only when they may start soon', () => {
    const at = (boards: AutopilotBoardStatus[], agents: AgentSummary[] = [], paused = false) => gateSignals('p1', { agents, autopilot: { paused, boards }, maxRunning: 6, running: 0 });
    const others = [agent('r', 'p1', { reviewOf: 'a' }), agent('x', 'p1', { archived: { at: 1, reason: 'completed', worktreeRemoved: true } }), agent('d', 'p1', { workIn: 'artifact-folder' }), agent('f', 'p1', { workIn: 'project-folder' }), agent('i', 'p1', { status: 'ready-for-review' }), agent('o', 'p2')];
    expect(at([], [...others, agent('b', 'p1'), agent('n', 'p1', { status: 'needs-permission' })]).buildersWorking).toBe(2);
    for (const holding of ['paused', 'daily_cap', 'review_wip', 'main_failing', 'rate_limited', 'usage_ceiling', 'signed_out', 'untrusted'] as const) expect(at([board('p1', { eligible: 3, holding })]).cardsEligible).toBe(0);
    // A slot kept free for work being verified: its cards start only once that work is verified, not within the hold.
    expect(at([board('p1', { eligible: 3, holding: 'gate_reserve' })]).cardsEligible).toBe(0);
    expect(at([board('p1', { eligible: 3 })], [], true).cardsEligible).toBe(0);
    // Main fails: only its fixer may start.
    expect(at([board('p1', { eligible: 3, mainFailing: 'Test' })]).cardsEligible).toBe(1);
    // Two started for cards, one of them still queued for an agent slot.
    expect(at([board('p1', { running: 2 })], [agent('b', 'p1')])).toMatchObject({ buildersWorking: 1, cardsEligible: 1 });
    expect(at([board('p2', { running: 2, eligible: 1 })])).toMatchObject({ cardsEligible: 0, agentSlots: 3 });
  });
});

describe('who gets a free check slot', { timeout: 30_000 }, () => {
  it('two projects waiting: the slots alternate between them, however many one has', async () => {
    const t = setup({ batching: false });
    await t.submit('a1', 'p1');
    await t.took(1);
    for (const id of ['a2', 'a3', 'a4']) await t.submit(id, 'p1');
    for (const id of ['b1', 'b2']) await t.submit(id, 'p2');
    for (let i = 0; i < 5; i++) await t.next();
    expect(t.started).toEqual(['a1', 'b1', 'a2', 'b2', 'a3', 'a4']);
  });

  it('landing batches first, then a ready gate batch (one slot whatever its size), then single runs', async () => {
    const t = setup();
    const landing = await t.svc.takeSlot(new AbortController().signal);
    await t.manual('m1', 'p2');
    for (const id of ['a1', 'a2', 'a3']) await t.submit(id, 'p1');
    let second: (() => void) | undefined;
    const waits = t.svc.takeSlot(new AbortController().signal).then((r) => (second = r));
    await t.looks();
    expect(t.started).toEqual([]);
    landing!();
    await waits;
    await t.looks();
    expect(t.started).toEqual([]);
    second!();
    await t.took(1);
    expect(t.started).toEqual(['main+a1+a2+a3']);
    expect(t.svc.gatePlan('p1')).toMatchObject({ state: 'batch', size: 3 });
    expect(await t.next()).toBe('m1');
  });

  it('a project whose batches keep coming does not starve a single run of another project, nor its own', async () => {
    const t = setup();
    const release = await t.svc.takeSlot(new AbortController().signal);
    await t.manual('own', 'p1');
    for (const id of ['a1', 'a2']) await t.submit(id, 'p1');
    await t.manual('m1', 'p2');
    release!();
    await t.took(1);
    for (const id of ['a3', 'a4']) await t.submit(id, 'p1');
    await t.next();
    await t.next();
    await t.next();
    expect(t.started).toEqual(['main+a1+a2', 'm1', 'own', 'main+a3+a4']);
  });

  it("fast checks first: they go before another project's run and cost no turn, so the batch still gets its own", async () => {
    const t = setup({ checks: TWO });
    t.kv.set('checks:typical:p1', { lint: [1000, 1000, 1000], test: [600_000, 600_000, 600_000] });
    const release = await t.svc.takeSlot(new AbortController().signal);
    await t.manual('m1', 'p2');
    for (const id of ['a1', 'a2']) await t.submit(id, 'p1');
    release!();
    await t.took(1);
    await t.next();
    await t.next();
    expect(t.started).toEqual(['a1:fast', 'a2:fast', 'main+a1+a2']);
    expect(await t.next()).toBe('m1:fast');
  });

  it("a held slot goes to another project's run within one look, and the hold is not shown while no slot is free", async () => {
    const t = setup();
    for (const id of ['b1', 'b2']) t.add(id, 'p1');
    await t.submit('a1', 'p1');
    await t.looks();
    expect(t.svc.gatePlan('p1')).toMatchObject({ state: 'hold' });
    expect(t.started).toEqual([]);
    await t.submit('c1', 'p2');
    await t.took(1);
    expect(t.started).toEqual(['c1']);
    expect(t.svc.gatePlan('p1')).toBeUndefined();
    await t.looks();
    expect(t.agents.get('a1')!.checksRun?.waiting).toBeUndefined();
    expect(t.agents.get('a1')!.checksRun?.waitingUntil).toBeUndefined();
    // The slot is free again within the bound: held again for p1's builders.
    const end = t.started.length;
    await t.svc.cancelAndWait('c1');
    await vi.waitFor(() => expect(t.svc.gatePlan('p1')).toMatchObject({ state: 'hold' }), WAIT);
    expect(t.started).toHaveLength(end);
  });

  it("two holding projects: the one whose planner stops waiting takes the slot, the other's hold does not keep it", async () => {
    const t = setup();
    t.add('b1', 'p1');
    t.add('b2', 'p2');
    await t.submit('a1', 'p1');
    await t.submit('c1', 'p2');
    await t.looks();
    expect(t.started).toEqual([]);
    t.idle('b2');
    await t.took(1);
    expect(t.started).toEqual(['c1']);
  });

  it('a submission that joins during the hold is checked with the first, together', async () => {
    const t = setup();
    t.add('a2', 'p1');
    await t.submit('a1', 'p1');
    await t.looks();
    expect(t.started).toEqual([]);
    await t.submit('a2', 'p1');
    await t.took(1);
    expect(t.started).toEqual(['main+a1+a2']);
  });
});
