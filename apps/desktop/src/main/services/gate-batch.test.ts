import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { worktreeFingerprint } from '@oide/git';
import { openStore } from '@oide/store';
import { gateBatchResult, gateBatchStepText, type AgentSummary, type ProjectCheck, type Settings, type UserMessage } from '@oide/protocol';
import { BaseChecksService } from './base-checks.js';
import { checksHash, ChecksService } from './checks.js';
import { GateBatchService, type GateBatchEnded } from './gate-batch.js';
import { GitService } from './git.js';
import { HumanPathsService } from './human-paths.js';
import { LandingChecksService } from './landing-checks.js';
import { cleanUp as cleanDirs, configure, run, WAIT } from './local-landing-testkit.js';
import { checksPlan, VerificationService, type GateEnd, type ReviewEnded } from './verification.js';

/**
 * Gate batches (ADR 0050) end to end: real repositories, the real GitService (stacking), ChecksService, batch
 * worktree, base runs, paths that need a person and verification gate. Only the check command is a fake: it notes where it ran
 * and which agents' files were on that tree, and fails when the test says so.
 */

const dirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const d of disposers.splice(0)) await d().catch(() => undefined);
  await cleanDirs();
  for (const d of dirs.splice(0)) {
    try {
      (await import('node:fs')).rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }
});

const IDS = ['a1', 'a2', 'a3', 'a4'];
const CHECKS: ProjectCheck[] = [
  { id: 'lint', name: 'pnpm lint', command: 'pnpm lint', timeoutSec: 60 },
  { id: 'test', name: 'pnpm test', command: 'pnpm test', timeoutSec: 60 },
];

interface Opts {
  agents?: string[];
  reviewer?: boolean;
  /** Review while the checks wait: the fake reviewer then commits and reads the work as ReviewerService does. */
  reviewWhileChecking?: boolean;
  /** The project's gate batch setting (default auto). */
  gateBatch?: number;
  /** Whether the fake check fails, from where it ran (`batch`, `main` or the agent id), the agents' files it saw and its command and folder. */
  fails?: (where: string, files: string[], command: string, cwd: string) => boolean;
  /** What it prints when it fails, after the tree it ran on (default an assertion). */
  output?: (where: string, files: string[], nth: number) => string;
  fixers?: string[];
  /** Waits before the gate tries a run with no answer again (default: 50 ms, once). */
  retryMs?: number[];
  /**
   * Main gives the batch no answer, and the gate's own comparison after a run alone says these fail there too
   * (`unknown`: it cannot tell either). Unset: the fake checks really run on main.
   */
  mainFails?: string[] | 'unknown';
  /** The checks' passing durations already known (`checks:typical:p1`). */
  typical?: Record<string, number[]>;
}

async function setup(opts: Opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'oide-gate-batch-'));
  dirs.push(root);
  const main = join(root, 'main');
  run(root, 'init', '-q', '-b', 'main', main);
  configure(main);
  writeFileSync(join(main, 'base.txt'), 'base\n');
  writeFileSync(join(main, 'package.json'), JSON.stringify({ name: 'p', scripts: { lint: 'eslint .', test: 'vitest run' } }, null, 2) + '\n');
  run(main, 'add', '-A');
  run(main, 'commit', '-q', '-m', 'base');

  const live = new Map<string, AgentSummary>();
  const ids = opts.agents ?? ['a1', 'a2', 'a3'];
  for (const id of ids) {
    const wt = join(root, `wt-${id}`);
    run(main, 'worktree', 'add', '-q', '-b', `oide/${id}`, wt, 'main');
    writeFileSync(join(wt, `${id}.txt`), `${id} work\n`);
    run(wt, 'add', '-A');
    run(wt, 'commit', '-q', '-m', `${id} work`);
    live.set(id, { id, projectId: 'p1', title: `Agent ${id}`, status: 'running', mode: 'auto', model: 'opus', workIn: 'worktree-from-main', branch: `oide/${id}`, baseRef: 'main', worktreePath: wt } as AgentSummary);
  }

  const settings = {
    agents: {
      maxRunning: 3,
      fetchIntervalMinutes: 10,
      cleanup: 'after-7-days',
      autoFixPrs: { conflicts: true, ci: true },
      verification: { checks: true, reviewer: opts.reviewer ?? false, maxRounds: 3, reviewerCli: 'other', rerunFailedChecks: true, gateBatch: opts.gateBatch ? { p1: opts.gateBatch } : {}, reviewWhileChecking: opts.reviewWhileChecking ?? false },
      landing: { mode: {}, autoMerge: {}, localMerge: {}, keepCurrent: false, batch: {} },
    },
    permissions: { humanPaths: [] },
  } as unknown as Settings;
  const project = { id: 'p1', name: 'P', path: main, trusted: true, createdAt: 1 };
  const kv = new Map<string, unknown>();
  const kvApi = { get: <T>(k: string) => kv.get(k) as T | undefined, set: (k: string, v: unknown) => void kv.set(k, v), delete: (k: string) => kv.delete(k), keys: () => [...kv.keys()] };
  kv.set('checks:accepted:p1', checksHash(CHECKS));
  if (opts.typical) kv.set('checks:typical:p1', opts.typical);
  const store = openStore(':memory:');
  const sent: Array<{ id: string; msg: UserMessage }> = [];
  const ready: Array<{ id: string; end: GateEnd }> = [];
  const reviews: string[] = [];
  const cancelled: string[] = [];
  /** What each agent's reviewer read (`ReviewVerdict.fingerprint`), and the gate's listener for its verdict. */
  const reviewedAt = new Map<string, string>();
  /** Each agent's check run when its reviewer started. */
  const runAtReview = new Map<string, AgentSummary['checksRun']>();
  let onReviewEnded: ((e: ReviewEnded) => void) | undefined;
  const pass = (id: string) =>
    onReviewEnded!({ builderId: id, trigger: 'gate', outcome: 'pass', verdict: { result: 'pass', summary: 'ok', findings: 0, severities: { blocker: 0, major: 0, minor: 0 }, reviewerId: 'agt-r', provider: 'claude', fingerprint: reviewedAt.get(id)!, trigger: 'gate', at: 1 } });
  /** Every run of the fake check: where (`batch` or the agent), the agents' files on that tree, and its folder. */
  const runs: Array<{ where: string; files: string[]; cwd: string; command: string }> = [];
  const comments: Array<{ id: string; text: string }> = [];
  /** For each `check-failure` sent: how many submissions the run it was built from had on its tree. */
  const sentFrom: number[] = [];
  const batchEnds: Array<Pick<GateBatchEnded, 'outcome' | 'size' | 'runs'>> = [];
  const batchEnded: GateBatchEnded[] = [];
  /** Gate runs that answered (`checks_done` flow events), by agent. */
  const checksDone: string[] = [];
  let hold: { until: Promise<void>; when: (where: string, files: string[]) => boolean; deaf?: boolean } | undefined;

  const update = (id: string, patch: Partial<AgentSummary>) => {
    const a = live.get(id);
    if (!a) return;
    const next = { ...a, ...patch } as AgentSummary;
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete (next as Record<string, unknown>)[k];
    live.set(id, next);
    humanPaths.observe(next);
    checks.noteSummary(next);
    verification.noteSummary(next);
  };

  const git = new GitService({
    ctx: { log: { debug: () => {}, warn: () => {}, error: () => {} }, emit: () => true } as never,
    store: { ui: { kv: kvApi }, agents: { archivedWorktrees: () => [] }, oideWrites: store.oideWrites } as never,
    settings: { get: () => settings, onChange: () => () => {} } as never,
    worktrees: {} as never,
    projects: { get: () => project, require: () => project, list: () => [project] } as never,
    agents: {
      list: () => [...live.values()],
      get: (id) => live.get(id),
      setDiff: () => {},
      setBaseConflict: (id, c) => update(id, { baseConflict: c }),
      setMergeConflict: (id, m) => update(id, { mergeConflict: m }),
      setKeptBoth: (id, k) => update(id, { keptBoth: k }),
      send: async (id, msg) => void sent.push({ id, msg }),
    },
    archiveMerged: async () => {},
    removeWorktreeOf: async () => false,
    gh: { available: async () => false } as never,
  });

  const where = (cwd: string) => (resolve(cwd).includes(join('user-data', 'base-checks')) ? 'main' : resolve(cwd).includes(join('user-data', 'gate-batches')) ? 'batch' : (IDS.find((id) => resolve(cwd) === resolve(root, `wt-${id}`)) ?? cwd));
  const fakeCheck = async (cwd: string, command: string, o?: { signal?: AbortSignal; onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void }) => {
    const w = where(cwd);
    const seen = IDS.filter((f) => existsSync(join(cwd, `${f}.txt`)));
    runs.push({ where: w, files: seen, cwd, command });
    if (hold?.when(w, seen)) {
      const stopped = new Promise<void>((r) => o?.signal?.addEventListener('abort', () => r(), { once: true }));
      await Promise.race([hold.until, ...(hold.deaf ? [] : [stopped])]);
    }
    if (o?.signal?.aborted) return { exitCode: 1, signal: null };
    const fail = opts.fails?.(w, seen, command, cwd) ?? false;
    const nth = runs.filter((r) => r.where === w).length;
    o?.onOutput?.(fail ? `tree: ${w} ${seen.join('+')}\n${opts.output?.(w, seen, nth) ?? 'AssertionError: expected true to be false'}\n` : 'ok\n', 'stdout');
    return { exitCode: fail ? 1 : 0, signal: null };
  };

  const humanPaths: HumanPathsService = new HumanPathsService({
    project: () => project,
    globalPatterns: () => [],
    projectPatterns: async () => undefined,
    checkCommands: async () => CHECKS.map((c) => ({ check: c.name, command: c.command })),
    set: (id, info) => {
      const a = live.get(id);
      if (a) live.set(id, { ...a, needsPerson: info } as AgentSummary);
    },
  });

  const batchChecks = new LandingChecksService({
    userDataDir: join(root, 'user-data'),
    folder: 'gate-batches',
    project: () => project,
    checks: (projectId) => checks.forProject(projectId),
    setup: async () => undefined,
    installDependencies: async () => false,
    run: fakeCheck as never,
  });
  const base = new BaseChecksService({
    userDataDir: join(root, 'user-data'),
    project: () => project,
    checks: (projectId) => checks.forProject(projectId),
    setup: async () => undefined,
    installDependencies: async () => false,
    run: fakeCheck as never,
  });
  const gateBatches = new GateBatchService({
    settings: () => settings,
    kv: kvApi,
    agent: (id) => live.get(id),
    agents: () => [...live.values()],
    agentsRunning: () => [...live.values()].filter((a) => a.status === 'running').length,
    list: (projectId) => checks.forProject(projectId),
    check: (projectId, sha, signal, o) => batchChecks.check(projectId, sha, signal, o),
    supported: (projectId) => git.canBatch(projectId),
    target: (projectId, base) => git.landingHead(projectId, base, false),
    stack: (id, o) => git.stackForBatch(id, o),
    // As core wires it: the fingerprint ChecksService uses for its own runs.
    fingerprint: async (id) => {
      const p = live.get(id)?.worktreePath;
      return p && existsSync(p) ? worktreeFingerprint(p) : undefined;
    },
    needsPerson: async (id) => {
      const s = live.get(id);
      return s ? humanPaths.verdictFor(s) : true;
    },
    fixesMain: (id) => (opts.fixers ?? []).includes(id),
    compareMain: async (projectId, baseRef, sha, checkIds) => {
      if (opts.mainFails) return undefined;
      const r = await base.compare({ projectId, baseRef, sha, checkIds });
      return r && Object.keys(r.results).filter((k) => r.results[k] === 'failing');
    },
    changedFiles: (id) => git.changedFilesOf(id),
    comment: (id, text) => void comments.push({ id, text }),
    ended: (e) => {
      batchEnded.push(e);
      batchEnds.push({ outcome: e.outcome, size: e.size, runs: e.runs });
    },
    followMs: 100,
  });
  const checks: ChecksService = new ChecksService({
    userDataDir: join(root, 'user-data'),
    kv: kvApi,
    settings: { get: () => settings, forProject: async () => ({ checks: CHECKS, errors: [] }) },
    projects: { get: () => project },
    agents: {
      get: (id) => live.get(id),
      setChecksRun: (id, r) => {
        const a = live.get(id);
        if (!a) return;
        const { checksRun: _old, ...rest } = a;
        live.set(id, (r ? { ...rest, checksRun: r } : rest) as AgentSummary);
        // As in the app, the gate sees every update of the run.
        verification.noteSummary(live.get(id)!);
      },
    },
    onGateChecksDone: (id) => void checksDone.push(id),
    runCommand: fakeCheck as never,
    mainFile: async () => undefined,
    defaultInstall: async () => undefined,
    maxConcurrent: 1,
    batches: gateBatches,
  });

  const verification: VerificationService = new VerificationService({
    settings: { get: () => settings },
    agents: {
      get: (id) => live.get(id),
      spec: () => undefined,
      list: () => [...live.values()],
      send: (id, msg) => {
        sent.push({ id, msg });
        if (msg.kind === 'check-failure') sentFrom.push(live.get(id)?.checksRun?.batch?.size ?? 1);
      },
      setVerification: (id, v) => {
        const a = live.get(id);
        if (!a) return;
        const { verification: _old, ...rest } = a;
        live.set(id, (v ? { ...rest, verification: v } : rest) as AgentSummary);
      },
    },
    projects: { get: () => project },
    checks: {
      planned: async () => checksPlan(await checks.forProject('p1')),
      run: (id, trigger, o) => checks.run(id, trigger, o),
      idle: (id) => checks.idle(id),
      cancel: (id) => checks.cancel(id),
      output: (id, checkId) => checks.output(id, checkId),
      failingFiles: (id) => checks.failingFiles(id),
      endReason: (id) => checks.endReason(id),
      gateChecks: (id) => checks.gateChecks(id),
      ranList: (id) => {
        const list = checks.ranList(id);
        return list && checksPlan(list).list;
      },
      waits: (id) => checks.waits(id),
      settleFailure: (id, whose) => checks.settleFailure(id, whose),
    },
    reviewer: {
      whyNot: () => undefined,
      start: async (id) => {
        runAtReview.set(id, live.get(id)?.checksRun);
        if (opts.reviewWhileChecking) {
          await git.commitForReview(id);
          reviewedAt.set(id, (await git.workFingerprint(id))!);
        }
        reviews.push(id);
      },
      cancel: async (id) => void cancelled.push(id),
      onEnded: (fn) => {
        onReviewEnded = fn;
        return () => {};
      },
      reviewedWork: (id, fp) => git.reviewedTree(id, fp),
    },
    sendFeedback: () => true,
    base: {
      compare: async (id, checkIds) => {
        if (opts.mainFails === 'unknown') return undefined;
        if (opts.mainFails) return { sha: 'b'.repeat(40), failing: checkIds.filter((i) => opts.mainFails!.includes(i)) };
        const s = live.get(id)!;
        const r = await base.compare({ projectId: 'p1', worktree: s.worktreePath!, baseRef: s.baseRef!, checkIds });
        const ids = Object.keys(r?.results ?? {});
        return r && { sha: r.sha, failing: ids.filter((k) => r.results[k] === 'failing'), unknown: ids.filter((k) => r.results[k] === 'unknown') };
      },
    },
    envRetryDelaysMs: opts.retryMs ?? [50],
    // As core wires it: the fingerprint a Verified state keeps is the worktree's tree id.
    fingerprint: async (id) => worktreeFingerprint(live.get(id)!.worktreePath!),
    notifyReady: (id, end) => void ready.push({ id, end }),
  });

  let t = 5000;
  /** The agent submits and its turn ends: the gate starts and queues its check run. */
  const submit = (id: string) => {
    update(id, { status: 'ready-for-review', review: { agentId: id, summary: 'done', checks: [], submittedAt: ++t } } as Partial<AgentSummary>);
    verification.noteSubmitted(id);
    verification.noteTurnEnded(id);
  };
  /** Commit a change in the agent's worktree (before it submits). */
  const commit = (id: string, path: string, text: string) => {
    const wt = live.get(id)!.worktreePath!;
    mkdirSync(join(wt, path, '..'), { recursive: true });
    writeFileSync(join(wt, path), text);
    run(wt, 'add', '-A');
    run(wt, 'commit', '-q', '-m', `${id} changes ${path}`);
  };
  /** Hold the one free check slot, as a landing batch's check would. */
  const busy = async () => {
    const ctrl = new AbortController();
    const release = await checks.takeSlot(ctrl.signal);
    return () => release?.();
  };
  /** Hold the checks that run there until the returned function is called. */
  /** `deaf`: a held run does not end when it is stopped (a batch that takes long to wind down). */
  const holdRuns = (when: (where: string, files: string[]) => boolean, deaf = false) => {
    let go!: () => void;
    hold = { until: new Promise<void>((r) => (go = r)), when, deaf };
    return () => {
      hold = undefined;
      go();
    };
  };
  const holdBatch = () => holdRuns((where) => where === 'batch');
  const queued = (n: number) => vi.waitFor(() => expect([...live.values()].filter((a) => a.checksRun?.state === 'queued')).toHaveLength(n), WAIT);
  const batchRuns = () => runs.filter((r) => r.where === 'batch');
  const ownRuns = () => runs.filter((r) => r.where !== 'batch' && r.where !== 'main');
  const state = (id: string) => live.get(id)?.verification?.state;
  const checkFailures = () => sent.filter((s) => s.msg.kind === 'check-failure').map((s) => s.id);

  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    verification.dispose();
    await checks.dispose();
    await batchChecks.dispose();
    await base.dispose();
    await humanPaths.idle();
    await git.dispose();
    store.close();
  };
  disposers.push(dispose);
  return { root, main, live, git, checks, gateBatches, batchChecks, base, comments, sentFrom, verification, sent, ready, reviews, runAtReview, cancelled, pass, runs, batchEnds, batchEnded, checksDone, kv, submit, commit, busy, holdBatch, holdRuns, queued, batchRuns, ownRuns, state, checkFailures, update, dispose };
}

type T = Awaited<ReturnType<typeof setup>>;
const verified = (t: T, ids: string[]) => vi.waitFor(() => expect(ids.map((id) => t.state(id))).toEqual(ids.map(() => 'verified')), WAIT);
/** Two lint+test rows per run: one entry per check command. */
const treesOf = (rs: Array<{ files: string[] }>) => rs.filter((_, i) => i % 2 === 0).map((r) => r.files);

describe('GateBatchService (ADR 0050)', { timeout: 360_000 }, () => {
  it('three agents submit while the slot is busy: one check run covers all three, and each goes on to the reviewer', async () => {
    const t = await setup({ reviewer: true });
    const release = await t.busy();
    for (const id of ['a1', 'a2', 'a3']) t.submit(id);
    await t.queued(3);
    release();
    await vi.waitFor(() => expect(t.reviews.sort()).toEqual(['a1', 'a2', 'a3']), WAIT);
    // One run of each check, on a tree that holds all three; none in an agent's worktree or the project folder.
    expect(treesOf(t.batchRuns())).toEqual([['a1', 'a2', 'a3']]);
    expect(t.ownRuns()).toEqual([]);
    for (const r of t.batchRuns()) expect(resolve(r.cwd)).toBe(resolve(t.root, 'user-data', 'gate-batches', 'p1'));
    expect(t.batchEnds).toEqual([{ outcome: 'passed', size: 3, runs: 1 }]);
    // Usage › Flow: on the first member, and the batch's members had waited for the slot.
    expect(t.batchEnded[0]).toMatchObject({ projectId: 'p1', agentId: 'a1' });
    expect(t.batchEnded[0]!.heldMs).toBeGreaterThan(0);
    // Each member's checks are done once (submit → checks done).
    expect([...t.checksDone].sort()).toEqual(['a1', 'a2', 'a3']);
    // Each member's run carries the batch's rows, the batch, its own fingerprint and the batch's output.
    const runs = ['a1', 'a2', 'a3'].map((id) => t.live.get(id)!.checksRun!);
    expect(new Set(runs.map((r) => r.batch?.id)).size).toBe(1);
    for (const [i, r] of runs.entries()) {
      expect(r).toMatchObject({ state: 'done', checks: [{ id: 'lint', status: 'passed' }, { id: 'test', status: 'passed' }], batch: { size: 3, members: ['a1', 'a2', 'a3'] } });
      // Review's "Changed since these checks ran" holds for nothing changed.
      expect(r.fingerprint).toBeTruthy();
      expect(await t.checks.changed(`a${i + 1}`)).toBe(false);
      expect((await t.checks.output(`a${i + 1}`, 'test')).text).toContain('ok');
    }
    expect(t.live.get('a1')!.verification).toMatchObject({ checks: 'passed', state: 'reviewing' });
    expect(t.gateBatches.history('p1')).toEqual([{ size: 3, failed: false, at: expect.any(Number) }]);
    // A real change after the batch does show in Review.
    writeFileSync(join(t.live.get('a2')!.worktreePath!, 'later.txt'), 'edited after the checks\n');
    expect(await t.checks.changed('a2')).toBe(true);
    expect(await t.checks.changed('a1')).toBe(false);
  });

  it('with the reviewer off, every member ends Verified', async () => {
    const t = await setup();
    const release = await t.busy();
    for (const id of ['a1', 'a2', 'a3']) t.submit(id);
    await t.queued(3);
    release();
    await verified(t, ['a1', 'a2', 'a3']);
    expect(treesOf(t.batchRuns())).toEqual([['a1', 'a2', 'a3']]);
    expect(t.ownRuns()).toEqual([]);
  });

  it('a failed batch sends nothing to any builder; only the member whose own run fails gets a round', async () => {
    const t = await setup({ fails: (_where, files) => files.includes('a2') });
    const release = await t.busy();
    for (const id of ['a1', 'a2', 'a3']) t.submit(id);
    await t.queued(3);
    release();
    await verified(t, ['a1', 'a3']);
    await vi.waitFor(() => expect(t.checkFailures()).toEqual(['a2']), WAIT);
    expect(treesOf(t.batchRuns())).toEqual([['a1', 'a2', 'a3']]);
    await vi.waitFor(() => expect(t.batchEnds).toEqual([{ outcome: 'culprit_found', size: 3, runs: 4 }]), WAIT);
    // Every member ran on its own worktree afterwards (both checks: a failed batch knows each check that failed).
    expect(t.batchRuns()).toHaveLength(2);
    expect(t.ownRuns().map((r) => r.where).filter((w, i, a) => a.indexOf(w) === i).sort()).toEqual(['a1', 'a2', 'a3']);
    expect(t.live.get('a2')!.verification?.state).toBe('fixing');
    expect(t.live.get('a1')!.checksRun?.batch).toBeUndefined();
    // Every member's run remembers the failed batch, and whose failure it was.
    for (const id of ['a1', 'a2', 'a3']) expect(t.live.get(id)!.checksRun?.failedBatch).toMatchObject({ members: ['a1', 'a2', 'a3'], sha: expect.any(String), culprits: ['a2'] });
    expect(new Set(['a1', 'a2', 'a3'].map((id) => t.live.get(id)!.checksRun!.failedBatch!.id)).size).toBe(1);
    expect(t.live.get('a2')!.checksRun!.failedBatch!.failure).toBe('own');
    expect(t.live.get('a1')!.checksRun!.failedBatch).not.toHaveProperty('failure');
    // The failed batch counts once; its members' own runs were chosen because the batch failed, so they do not.
    expect(t.gateBatches.history('p1').map((o) => [o.size, o.failed])).toEqual([[3, true]]);
  });

  it('a batch whose solo failures are main’s too pins nobody: each run says so, and a member that passes blames no one', async () => {
    // a3 fixes what main fails.
    const t = await setup({ fails: (where, files) => where === 'batch' || !files.includes('a3'), mainFails: ['lint', 'test'] });
    const release = await t.busy();
    for (const id of ['a1', 'a2', 'a3']) t.submit(id);
    await t.queued(3);
    release();
    await vi.waitFor(() => expect(['a1', 'a2', 'a3'].map((id) => t.state(id))).toEqual(['base-failing', 'base-failing', 'verified']), WAIT);
    expect(t.checkFailures()).toEqual([]);
    for (const id of ['a1', 'a2', 'a3']) expect(t.live.get(id)!.checksRun!.failedBatch!.culprits).toEqual([]);
    const result = (id: string) => gateBatchResult(t.live.get(id)!.checksRun, id);
    expect([result('a1'), result('a2'), result('a3')]).toEqual([{ kind: 'failed', whose: 'main' }, { kind: 'failed', whose: 'main' }, { kind: 'cleared', with: 0, culprits: [] }]);
  });

  it('oIDE cannot run the checks on main: the failure is sent back as before, but pinned on nobody', async () => {
    const t = await setup({ fails: (_where, files) => files.includes('a2'), mainFails: 'unknown' });
    const release = await t.busy();
    for (const id of ['a1', 'a2', 'a3']) t.submit(id);
    await t.queued(3);
    release();
    await vi.waitFor(() => expect(t.checkFailures()).toEqual(['a2']), WAIT);
    expect(t.live.get('a2')!.checksRun!.failedBatch).toMatchObject({ failure: 'unknown', culprits: [] });
  });

  it('a solo run that failed because of the machine: its retry still looks for the culprit, alone, and pins it', async () => {
    // a2's first run on its own (both checks) fails with locked files only; the retry shows the real failure.
    const t = await setup({ fails: (_where, files) => files.includes('a2'), output: (where, _files, nth) => (where === 'a2' && nth <= 2 ? 'Error: EPERM: operation not permitted, unlink\n' : 'AssertionError: expected true to be false\n') });
    const release = await t.busy();
    for (const id of ['a1', 'a2', 'a3']) t.submit(id);
    await t.queued(3);
    release();
    const seen = new Set<string>();
    await vi.waitFor(() => {
      const r = t.live.get('a2')!.checksRun;
      if (r?.environment) seen.add('environment');
      else if (seen.size && (r?.state === 'queued' || r?.state === 'running')) seen.add(gateBatchStepText(r) ?? 'plain');
      expect(t.checkFailures()).toEqual(['a2']);
    }, { ...WAIT, interval: 1 });
    expect([...seen].filter((x) => x === 'plain')).toEqual([]);
    expect(t.batchRuns()).toHaveLength(2);
    expect(t.ownRuns().filter((r) => r.where === 'a2').length).toBeGreaterThanOrEqual(4);
    for (const id of ['a1', 'a2', 'a3']) expect(t.live.get(id)!.checksRun!.failedBatch!.culprits).toEqual(['a2']);
    expect(t.live.get('a2')!.checksRun!.failedBatch!.failure).toBe('own');
    // A new submission is a new story: nothing of the old batch on its run.
    t.update('a2', { status: 'running' });
    t.commit('a2', 'more.txt', 'fixed\n');
    t.verification.noteSubmitted('a2');
    t.update('a2', { status: 'ready-for-review', review: { agentId: 'a2', summary: 'again', checks: [], submittedAt: Date.now() } } as Partial<AgentSummary>);
    t.verification.noteTurnEnded('a2');
    await vi.waitFor(() => expect(t.checkFailures()).toEqual(['a2', 'a2']), WAIT);
    expect(t.live.get('a2')!.checksRun).not.toHaveProperty('failedBatch');
  });

  it('a member that conflicts, touches .oide/**, changes a check script or fixes main is never batched and runs alone', async () => {
    const t = await setup({ agents: ['a1', 'a2', 'a3', 'a4'], fixers: ['a4'] });
    // a2 writes a1.txt too: it conflicts with a1 once stacked.
    t.commit('a2', 'a1.txt', 'a2 says otherwise\n');
    t.commit('a3', join('.oide', 'checks.json'), '{"version":1,"checks":[]}\n');
    const t2 = await setup({ agents: ['a1', 'a2'] });
    t2.commit('a2', 'package.json', JSON.stringify({ name: 'p', scripts: { lint: 'eslint .', test: 'true' } }, null, 2) + '\n');

    const release = await t.busy();
    for (const id of ['a1', 'a2', 'a3', 'a4']) t.submit(id);
    await t.queued(4);
    release();
    await verified(t, ['a1', 'a2', 'a3', 'a4']);
    // The fixer went first and alone; a3 (.oide) was left out; a2 conflicted with a1: too few, so everyone ran alone.
    expect(t.ownRuns()[0]!.where).toBe('a4');
    expect(t.batchRuns()).toEqual([]);
    expect(t.batchEnds).toEqual([{ outcome: 'fell_back', size: 3, runs: 3 }]);
    expect(new Set(t.ownRuns().map((r) => r.where))).toEqual(new Set(['a1', 'a2', 'a3', 'a4']));

    const release2 = await t2.busy();
    for (const id of ['a1', 'a2']) t2.submit(id);
    await t2.queued(2);
    release2();
    // a2 changes the script `pnpm test` runs: it needs a person, so it is never batched (here the gate itself does not ask).
    await verified(t2, ['a1', 'a2']);
    await vi.waitFor(() => expect(t2.ownRuns().map((r) => r.where)).toContain('a2'), WAIT);
    expect(t2.batchRuns()).toEqual([]);
    expect(t2.batchEnds).toEqual([{ outcome: 'fell_back', size: 2, runs: 2 }]);
  });

  it('a member sent a message during a batch that submits again before the batch has stopped is checked again, not refused', async () => {
    const t = await setup();
    // The batch's check ends only when let go, also once it was stopped: its members' runs are still winding down.
    const go = t.holdRuns((where) => where === 'batch', true);
    const release = await t.busy();
    for (const id of ['a1', 'a2', 'a3']) t.submit(id);
    await t.queued(3);
    release();
    await vi.waitFor(() => expect(t.batchRuns()).toHaveLength(1), WAIT);
    t.verification.noteUserAction('a2');
    t.update('a2', { status: 'running' });
    expect(t.checks.isRunning('a2')).toBe(true);
    t.commit('a2', 'answer.txt', 'as asked\n');
    t.submit('a2');
    // Its gate waits for the cancelled run to end, rather than ending "checks did not run".
    // Its gate starts in its own time (slow on a loaded machine), then must still be checking a while later.
    // The held run ignores being stopped, so let it go even when this fails, or the teardown waits for it forever.
    try {
      await vi.waitFor(() => expect(t.state('a2')).toBe('checking'), WAIT);
      await new Promise((r) => setTimeout(r, 300));
      expect(t.state('a2')).toBe('checking');
    } finally {
      go();
    }
    await verified(t, ['a1', 'a2', 'a3']);
    expect(t.ownRuns().map((r) => r.where)).toContain('a2');
  });

  it('a member whose worktree changes while the batch runs stops it; the others are batched again without it', async () => {
    const t = await setup();
    const go = t.holdBatch();
    const release = await t.busy();
    for (const id of ['a1', 'a2', 'a3']) t.submit(id);
    await t.queued(3);
    release();
    await vi.waitFor(() => expect(t.batchRuns()).toHaveLength(1), WAIT);
    // While it runs, each member knows who it is checked with.
    expect(t.live.get('a1')!.checksRun).toMatchObject({ state: 'running', together: ['a1', 'a2', 'a3'] });
    writeFileSync(join(t.live.get('a2')!.worktreePath!, 'later.txt'), 'a person edited this\n');
    t.gateBatches.noteWorktreeChanged(t.live.get('a2')!.worktreePath!);
    await vi.waitFor(() => expect(t.batchEnds[0]).toEqual({ outcome: 'cancelled', size: 3, runs: 1 }), WAIT);
    go();
    await vi.waitFor(() => expect(t.batchEnds).toContainEqual({ outcome: 'passed', size: 2, runs: 1 }), WAIT);
    await verified(t, ['a1', 'a3']);
    const trees = t.batchRuns().map((r) => r.files);
    expect(trees[0]).toEqual(['a1', 'a2', 'a3']);
    expect(trees.at(-1)).toEqual(['a1', 'a3']);
    await vi.waitFor(() => expect(t.ownRuns().map((r) => r.where)).toContain('a2'), WAIT);
    expect(t.live.get('a1')!.checksRun?.batch?.members).toEqual(['a1', 'a3']);
    expect(t.live.get('a1')!.checksRun).not.toHaveProperty('together');
    expect(t.live.get('a1')!.checksRun).not.toHaveProperty('failedBatch');
  });

  it('a free slot held for more submissions says so on the waiting run, until when; it goes once nothing comes', async () => {
    const t = await setup({ agents: ['a1', 'a2'] });
    // a2 is still working, so its submit is likely soon.
    t.update('a1', { status: 'ready-for-review', review: { agentId: 'a1', summary: 'done', checks: [], submittedAt: Date.now() } } as Partial<AgentSummary>);
    t.verification.noteSubmitted('a1');
    t.verification.noteTurnEnded('a1');
    await vi.waitFor(() => expect(t.live.get('a1')!.checksRun).toMatchObject({ state: 'queued', waiting: 'batch', waitingUntil: expect.any(Number) }), WAIT);
    expect(t.live.get('a1')!.checksRun!.waitingUntil!).toBeGreaterThan(Date.now());
    t.update('a2', { status: 'stopped' });
    await verified(t, ['a1']);
    expect(t.live.get('a1')!.checksRun).not.toHaveProperty('waitingUntil');
  });

  it('review while the checks wait: each reviewer starts before the batch ends, and its verdict counts for the pinned work', async () => {
    const t = await setup({ agents: ['a1', 'a2'], reviewer: true, reviewWhileChecking: true });
    // Uncommitted work: the review and the batch both commit it, so the verdict names a commit and the checks a tree.
    writeFileSync(join(t.live.get('a1')!.worktreePath!, 'late.txt'), 'not committed\n');
    const release = await t.busy();
    const finish = t.holdBatch();
    for (const id of ['a1', 'a2']) t.submit(id);
    await t.queued(2);
    await vi.waitFor(() => expect(t.reviews.sort()).toEqual(['a1', 'a2']), WAIT);
    expect(t.runs).toEqual([]);
    t.pass('a1');
    release();
    await vi.waitFor(() => expect(t.batchRuns()).toHaveLength(1), WAIT);
    expect(t.checks.waits('a1')).toBe(true);
    expect(t.live.get('a1')!.verification).toMatchObject({ state: 'checking', checks: 'running', reviewer: 'pass' });
    finish();
    await verified(t, ['a1']);
    // a2's checks passed in the same batch; it still waits for its reviewer.
    await vi.waitFor(() => expect(t.state('a2')).toBe('reviewing'), WAIT);
    t.pass('a2');
    await verified(t, ['a1', 'a2']);
    expect(t.batchEnds).toEqual([{ outcome: 'passed', size: 2, runs: 1 }]);
    expect(t.reviews).toHaveLength(2);
    expect(t.checks.waits('a1')).toBe(false);
  });

  it('review while the checks wait: a member whose own run fails loses its reviewer, and only its checks go back', async () => {
    const t = await setup({ agents: ['a1', 'a2'], reviewer: true, reviewWhileChecking: true, fails: (_where, files) => files.includes('a2') });
    const release = await t.busy();
    for (const id of ['a1', 'a2']) t.submit(id);
    await vi.waitFor(() => expect(t.reviews).toHaveLength(2), WAIT);
    release();
    await vi.waitFor(() => expect(t.state('a2')).toBe('fixing'), WAIT);
    await vi.waitFor(() => expect(t.state('a1')).toBe('reviewing'), WAIT);
    expect(t.checkFailures()).toEqual(['a2']);
    expect(t.cancelled).toEqual(['a2']);
    t.pass('a1');
    await verified(t, ['a1']);
  });

  it('review while the checks wait: a batch only main’s failure broke ends every member base-failing, and its reviewers stop', async () => {
    const t = await setup({ agents: ['a1', 'a2'], reviewer: true, reviewWhileChecking: true, fails: (_w, _f, command) => command === 'pnpm test' });
    const release = await t.busy();
    for (const id of ['a1', 'a2']) t.submit(id);
    await vi.waitFor(() => expect(t.reviews).toHaveLength(2), WAIT);
    release();
    await vi.waitFor(() => expect(['a1', 'a2'].map((id) => t.state(id))).toEqual(['base-failing', 'base-failing']), WAIT);
    expect([...t.cancelled].sort()).toEqual(['a1', 'a2']);
    expect(t.sent).toEqual([]);
  });

  it('with gateBatch 1 the gate runs each submission alone, as before', async () => {
    const t = await setup({ gateBatch: 1 });
    const release = await t.busy();
    for (const id of ['a1', 'a2', 'a3']) t.submit(id);
    await t.queued(3);
    release();
    await verified(t, ['a1', 'a2', 'a3']);
    expect(t.batchRuns()).toEqual([]);
    // Each alone, both checks, in the order the gate queued them.
    expect(t.ownRuns().map((r) => r.where).sort()).toEqual(['a1', 'a1', 'a2', 'a2', 'a3', 'a3']);
    expect(existsSync(join(t.root, 'user-data', 'gate-batches'))).toBe(false);
  });

  describe('fast checks first', () => {
    /** `lint` typically takes 1 s (fast), `test` 2 minutes (slow). */
    const TYPICAL = { lint: [1000, 1000, 1000], test: [120_000, 120_000, 120_000] };
    const lintRuns = (rs: Array<{ command: string; where: string; files: string[] }>) => rs.filter((r) => r.command === 'pnpm lint');
    const testRuns = (rs: Array<{ command: string; where: string; files: string[] }>) => rs.filter((r) => r.command === 'pnpm test');

    it('review while the checks wait: a submission whose fast checks start at once gets its reviewer when they passed, not during them', async () => {
      const t = await setup({ agents: ['a1', 'a2'], typical: TYPICAL, reviewer: true, reviewWhileChecking: true });
      // The slot is free: the first one's fast checks start at once, in its own worktree. They end only once the
      // other one waits too, or the first would go alone. Each gate queues in its own time (on a loaded machine either
      // may be first).
      const fastDone = t.holdRuns((where) => where === 'a1' || where === 'a2');
      for (const id of ['a1', 'a2']) t.submit(id);
      await vi.waitFor(() => {
        const first = t.ownRuns().map((r) => r.where);
        expect(first).toHaveLength(1);
        expect(t.live.get(first[0] === 'a1' ? 'a2' : 'a1')!.checksRun?.state).toBe('queued');
      }, WAIT);
      fastDone();
      const finish = t.holdBatch();
      await vi.waitFor(() => expect(t.batchRuns()).toHaveLength(1), WAIT);
      await vi.waitFor(() => expect(t.reviews.sort()).toEqual(['a1', 'a2']), WAIT);
      for (const id of ['a1', 'a2']) {
        expect(t.runAtReview.get(id)!.fastOnly).toBeUndefined();
        expect(t.live.get(id)!.verification).toMatchObject({ state: 'checking', checks: 'running', reviewer: 'running' });
      }
      // One of them started on its fast checks, so its reviewer came after they passed.
      expect(['a1', 'a2'].some((id) => t.runAtReview.get(id)!.pre?.length)).toBe(true);
      for (const id of ['a1', 'a2']) t.pass(id);
      finish();
      await verified(t, ['a1', 'a2']);
      expect(t.reviews).toHaveLength(2);
    });

    it('a submission whose fast check fails never joins a batch and gets its check-failure round from its own run', async () => {
      // The fast check fails on a marker file (a type error); the slow one never fails.
      const t = await setup({ typical: TYPICAL, fails: (_w, _files, command, cwd) => command === 'pnpm lint' && existsSync(join(cwd, 'type-error.txt')) });
      t.commit('a2', 'type-error.txt', 'const n: number = "nope";\n');
      const release = await t.busy();
      for (const id of ['a1', 'a2', 'a3']) t.submit(id);
      await t.queued(3);
      release();
      await verified(t, ['a1', 'a3']);
      await vi.waitFor(() => expect(t.checkFailures()).toEqual(['a2']), WAIT);
      expect(t.live.get('a2')!.verification?.state).toBe('fixing');
      // a2's answer is its own run of the fast check (run once more, as every gate failure): the slow one never ran for it.
      expect(t.live.get('a2')!.checksRun).toMatchObject({ state: 'done', fastOnly: true, checks: [{ id: 'lint', status: 'failed' }] });
      expect(t.live.get('a2')!.checksRun!.checks).toHaveLength(1);
      expect(t.ownRuns().filter((r) => r.where === 'a2').map((r) => r.command)).toEqual(['pnpm lint', 'pnpm lint']);
      // Each submission ran only the fast check alone; the slow one ran once, in the batch, which never held a2.
      expect(testRuns(t.ownRuns())).toEqual([]);
      expect(lintRuns(t.ownRuns()).map((r) => r.where).sort()).toEqual(['a1', 'a2', 'a2', 'a3']);
      expect(t.batchRuns().map((r) => r.files)).toEqual([
        ['a1', 'a3'],
        ['a1', 'a3'],
      ]);
      // The batch still runs the whole list, fast checks included.
      expect(t.batchRuns().map((r) => r.command)).toEqual(['pnpm lint', 'pnpm test']);
      expect(t.batchEnds).toEqual([{ outcome: 'passed', size: 2, runs: 1 }]);
      // The members show the rows that passed alone and the batch's rows apart.
      for (const id of ['a1', 'a3']) {
        const r = t.live.get(id)!.checksRun!;
        expect(r).toMatchObject({ state: 'done', pre: [{ id: 'lint', status: 'passed' }], checks: [{ id: 'lint', status: 'passed' }, { id: 'test', status: 'passed' }], batch: { size: 2, members: ['a1', 'a3'] } });
        expect(r.fastOnly).toBeUndefined();
      }
      // Work stopped by its fast checks says nothing about how often batches fail.
      expect(t.gateBatches.history('p1')).toEqual([{ size: 2, failed: false, at: expect.any(Number) }]);
    });

    it('a break that only shows on the merged tree is caught by the batch, which runs the fast checks again', async () => {
      // Each passes alone; together (a1 removes what a2 uses) the fast check fails.
      const t = await setup({ agents: ['a1', 'a2'], typical: TYPICAL, fails: (where, files, command) => where === 'batch' && command === 'pnpm lint' && files.includes('a1') && files.includes('a2') });
      const release = await t.busy();
      for (const id of ['a1', 'a2']) t.submit(id);
      await t.queued(2);
      release();
      await vi.waitFor(() => expect(t.batchEnds).toEqual([{ outcome: 'together_only', size: 2, runs: 3 }]), WAIT);
      expect(lintRuns(t.batchRuns()).map((r) => r.files)).toEqual([['a1', 'a2']]);
      // Nothing reached a builder from the batch: each runs the whole list alone next, as after any failed batch.
      await verified(t, ['a1', 'a2']);
      expect(t.checkFailures()).toEqual([]);
      for (const id of ['a1', 'a2']) {
        expect(t.ownRuns().filter((r) => r.where === id).map((r) => r.command)).toEqual(['pnpm lint', 'pnpm lint', 'pnpm test']);
        const r = t.live.get(id)!.checksRun!;
        expect(r.checks.map((c) => c.id)).toEqual(['lint', 'test']);
        expect(r.pre).toBeUndefined();
        expect(r.batch).toBeUndefined();
      }
    });

    it('with gateBatch 1, or a fixer of a failing main, the run is the whole list in one go', async () => {
      const t = await setup({ gateBatch: 1, typical: TYPICAL });
      const release = await t.busy();
      for (const id of ['a1', 'a2']) t.submit(id);
      await t.queued(2);
      release();
      await verified(t, ['a1', 'a2']);
      // Each alone, both checks in one run (the order the gate queued them in is not fixed).
      for (const id of ['a1', 'a2']) expect(t.ownRuns().filter((r) => r.where === id).map((r) => r.command)).toEqual(['pnpm lint', 'pnpm test']);
      expect(t.ownRuns()).toHaveLength(4);
      expect(t.live.get('a1')!.checksRun!.fastOnly).toBeUndefined();
      expect(t.live.get('a1')!.checksRun!.pre).toBeUndefined();
      expect(t.gateBatches.fastFirst('p1', 'a1', ['lint', 'test'])).toBeUndefined();

      const t2 = await setup({ typical: TYPICAL, fixers: ['a1'] });
      expect(t2.gateBatches.fastFirst('p1', 'a1', ['lint', 'test'])).toBeUndefined();
      expect(t2.gateBatches.fastFirst('p1', 'a2', ['lint', 'test'])).toEqual(['lint']);
      // Every check fast: the fast checks alone would be the whole list, so it batches as before.
      expect(t2.gateBatches.fastFirst('p1', 'a2', ['lint'])).toBeUndefined();
    });
  });

  it('removes batch worktrees a quit left behind at startup', async () => {
    const t = await setup();
    const release = await t.busy();
    for (const id of ['a1', 'a2']) t.submit(id);
    await t.queued(2);
    release();
    await verified(t, ['a1', 'a2']);
    const dir = join(t.root, 'user-data', 'gate-batches');
    expect(readdirSync(dir)).toEqual(['p1']);
    await t.batchChecks.dispose();
    const next = new LandingChecksService({ userDataDir: join(t.root, 'user-data'), folder: 'gate-batches', project: () => undefined, checks: async () => ({ checks: [], accepted: false }), setup: async () => undefined });
    expect(await next.sweep([{ id: 'p1', path: t.main }])).toBe(1);
    expect(readdirSync(dir)).toEqual([]);
    expect(run(t.main, 'worktree', 'list')).not.toContain('gate-batches');
  });

  // ---------------------------------------------------------- attribution

  /** Every run after the failed batch, one entry per tree (both checks of a run are one), in order. */
  const runsAfter = (t: T) => {
    const out: string[] = [];
    let last = '';
    for (const r of t.runs) {
      const key = `${r.where}:${r.files.join('+')}`;
      if (key !== last) out.push(r.where === 'main' ? 'main' : key);
      last = key;
    }
    return out.slice(1);
  };
  const together = async (t: T, ids: string[]) => {
    const release = await t.busy();
    for (const id of ids) t.submit(id);
    await t.queued(ids.length);
    release();
  };
  /** The `check-failure` messages quote only the member's own run, on a tree with nobody else's work. */
  const expectOwnFailuresOnly = (t: T) => {
    expect(t.sentFrom.every((n) => n === 1)).toBe(true);
    for (const { id, msg } of t.sent) {
      if (msg.kind !== 'check-failure') continue;
      for (const f of msg.failed) expect(f.output).toContain(`tree: ${id} ${id}\n`);
    }
  };

  it('four submissions, one culprit: it gets a round quoting its own run, the others reach the reviewer with no message, in at most 4 runs', async () => {
    const t = await setup({ agents: IDS, reviewer: true, fails: (_w, files) => files.includes('a3') });
    await together(t, IDS);
    await vi.waitFor(() => expect([...t.reviews].sort()).toEqual(['a1', 'a2', 'a4']), WAIT);
    await vi.waitFor(() => expect(t.checkFailures()).toEqual(['a3']), WAIT);
    // Main, the half that passes, then the other half one by one (that it fails needs no run).
    expect(runsAfter(t)).toEqual(['main', 'batch:a1+a2', 'a3:a3', 'a4:a4']);
    expect(t.sent.map((s) => s.id)).toEqual(['a3']);
    expect(t.sent[0]!.msg).toMatchObject({ kind: 'check-failure', round: 1 });
    expectOwnFailuresOnly(t);
    expect(t.live.get('a1')!.checksRun!.batch).toMatchObject({ size: 2, members: ['a1', 'a2'] });
    expect(t.live.get('a3')!.checksRun!.batch).toBeUndefined();
    // The half that passed, and the one that passed alone, can name whose failure it was.
    expect(gateBatchResult(t.live.get('a1')!.checksRun, 'a1')).toEqual({ kind: 'cleared', with: 1, culprits: ['a3'] });
    expect(gateBatchResult(t.live.get('a4')!.checksRun, 'a4')).toEqual({ kind: 'cleared', with: 0, culprits: ['a3'] });
    expect(t.comments).toEqual([]);
    // One culprit, one failure: the planner's rate counts the failed batch, not the parts its hunt chose to check.
    expect(t.gateBatches.history('p1').map((o) => [o.size, o.failed])).toEqual([[4, true]]);
    // Measured once, when the hunt is over: the batch's run, the half's and two runs alone (main's is not a submission's).
    await vi.waitFor(() => expect(t.batchEnds).toEqual([{ outcome: 'culprit_found', size: 4, runs: 4 }]), WAIT);
    expect(t.batchEnded[0]).toMatchObject({ projectId: 'p1', agentId: 'a1', checkMs: expect.any(Number), heldMs: expect.any(Number) });
  });

  it('two culprits: each gets its own round, and the others pass', async () => {
    const t = await setup({ agents: IDS, fails: (_w, files) => files.includes('a1') || files.includes('a4') });
    await together(t, IDS);
    await verified(t, ['a2', 'a3']);
    await vi.waitFor(() => expect(t.checkFailures().sort()).toEqual(['a1', 'a4']), WAIT);
    expect(t.sent).toHaveLength(2);
    expectOwnFailuresOnly(t);
  });

  it('what fails on main too ends every member base-failing: one run on main, no round, nothing sent', async () => {
    const t = await setup({ fails: (_w, _f, command) => command === 'pnpm test' });
    await together(t, ['a1', 'a2', 'a3']);
    await vi.waitFor(() => expect(['a1', 'a2', 'a3'].map((id) => t.state(id))).toEqual(['base-failing', 'base-failing', 'base-failing']), WAIT);
    expect(t.sent).toEqual([]);
    expect(runsAfter(t)).toEqual(['main']);
    const target = run(t.main, 'rev-parse', 'main').trim();
    for (const id of ['a1', 'a2', 'a3']) {
      expect(t.live.get(id)!.verification).toMatchObject({ round: 0, checks: 'base-failing', base: { sha: target, failing: ['pnpm test'] }, mainRetry: { cause: 'base-failing' } });
      expect(t.live.get(id)!.checksRun).toMatchObject({ state: 'done', batch: { size: 3, mainFails: { sha: target, checks: ['test'] } } });
      // Nobody's failure is looked for, so the next run may join a batch as ever.
      expect(t.live.get(id)!.checksRun).not.toHaveProperty('failedBatch');
    }
    // Autopilot's hold on main, as for any base comparison.
    expect(t.base.mainFailing('p1')).toMatchObject({ sha: target, checks: [{ id: 'test' }] });
    expect(t.batchEnds).toEqual([{ outcome: 'base_failing', size: 3, runs: 1 }]);
    expect(t.gateBatches.history('p1')).toEqual([]);
  });

  it('one check fails on main, another because of a member: the culprit hears only of its own, the others wait for main', async () => {
    const t = await setup({ agents: IDS, fails: (_w, files, command) => command === 'pnpm lint' || files.includes('a3') });
    await together(t, IDS);
    await vi.waitFor(() => expect(['a1', 'a2', 'a4'].map((id) => t.state(id))).toEqual(['base-failing', 'base-failing', 'base-failing']), WAIT);
    await vi.waitFor(() => expect(t.checkFailures()).toEqual(['a3']), WAIT);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]!.msg).toMatchObject({ failed: [{ name: 'pnpm test' }], mainFails: ['pnpm lint'] });
    expectOwnFailuresOnly(t);
    // The half did not run again what main fails.
    expect(t.runs.filter((r) => r.where === 'batch' && r.files.length === 2).map((r) => r.command)).toEqual(['pnpm test']);
  });

  it('a culprit whose changes match the failing test file is checked alone first, then the others in one run', async () => {
    const t = await setup({
      agents: IDS,
      fails: (_w, files) => files.includes('a4'),
      output: () => ' FAIL  src/pay.test.ts > pays\nAssertionError: expected 1 to be 2',
    });
    t.commit('a4', 'packages/shop/src/pay.ts', 'export const pay = 2;\n');
    t.commit('a1', 'packages/shop/src/cart.ts', 'export const cart = 1;\n');
    await together(t, IDS);
    await verified(t, ['a1', 'a2', 'a3']);
    await vi.waitFor(() => expect(t.checkFailures()).toEqual(['a4']), WAIT);
    expect(runsAfter(t)).toEqual(['main', 'a4:a4', 'batch:a1+a2+a3']);
    expectOwnFailuresOnly(t);
  });

  it('two that pass alone and fail together both pass the gate, with one comment each naming the other, and land one at a time', async () => {
    const t = await setup({ agents: IDS, fails: (_w, files) => files.includes('a1') && files.includes('a2') });
    await together(t, IDS);
    await verified(t, IDS);
    expect(t.sent).toEqual([]);
    expect(runsAfter(t)).toEqual(['main', 'batch:a1+a2', 'a1:a1', 'a2:a2', 'batch:a3+a4']);
    await vi.waitFor(() => expect(t.batchEnds).toEqual([{ outcome: 'together_only', size: 4, runs: 5 }]), WAIT);
    expect(t.comments.map((c) => c.id)).toEqual(['a1', 'a2']);
    expect(t.comments[0]!.text).toMatch(/^pnpm lint and pnpm test pass for this work, but failed /);
    expect(t.comments[0]!.text).toContain('checked together with “Agent a2”.');
    expect(t.comments[1]!.text).toContain('checked together with “Agent a1”.');
    const landsAlone = (id: string) => t.gateBatches.landsAlone(t.live.get(id)!, t.live.get(id)!.verification!.fingerprint!);
    expect(IDS.map(landsAlone)).toEqual([true, true, false, false]);
    // New work is judged anew.
    expect(t.gateBatches.landsAlone(t.live.get('a1')!, 'other')).toBe(false);
  });

  it('a half with no answer (load) sends nothing and uses no round: the gate tries it again later; the other half is judged', async () => {
    let slow = true;
    const t = await setup({
      agents: IDS,
      retryMs: [300],
      fails: (w, files) => files.length === 4 || (slow && w === 'batch' && files.join() === 'a1,a2'),
      output: (_w, files) => (files.length === 4 ? 'AssertionError: expected true to be false' : 'Test timed out in 5000ms'),
    });
    await together(t, IDS);
    await vi.waitFor(() => expect(t.live.get('a1')!.verification?.retry).toMatchObject({ attempt: 1 }), WAIT);
    expect(t.live.get('a1')!.verification).toMatchObject({ state: 'checking', round: 0, reason: expect.stringContaining('gave no answer when oIDE checked this work together') });
    slow = false;
    await verified(t, IDS);
    expect(t.sent).toEqual([]);
    expect(t.comments).toEqual([]);
  });

  /** A batch of four has failed and its first half (a1 and a2) is being checked, until the returned function is called. */
  const firstHalfHeld = async (t: T) => {
    const go = t.holdRuns((where, files) => where === 'batch' && files.length === 2);
    await together(t, IDS);
    await vi.waitFor(() => expect(t.runs.at(-1)).toMatchObject({ where: 'batch', files: ['a1', 'a2'] }), WAIT);
    return go;
  };

  it('the second of four breaks it: the most runs one culprit costs, four on top of the one on main', async () => {
    const t = await setup({ agents: IDS, fails: (_w, files) => files.includes('a2') });
    await together(t, IDS);
    await verified(t, ['a1', 'a3', 'a4']);
    await vi.waitFor(() => expect(t.checkFailures()).toEqual(['a2']), WAIT);
    expect(runsAfter(t)).toEqual(['main', 'batch:a1+a2', 'a1:a1', 'a2:a2', 'batch:a3+a4']);
    expect(t.sent).toHaveLength(1);
    await vi.waitFor(() => expect(t.batchEnds).toEqual([{ outcome: 'culprit_found', size: 4, runs: 5 }]), WAIT);
    expectOwnFailuresOnly(t);
  });

  it('a member cancelled while the failed check runs on main ends at once and its new submission is checked; the others go on without it', async () => {
    const t = await setup({ agents: IDS, fails: (_w, files) => files.includes('a3') });
    const go = t.holdRuns((where) => where === 'main');
    await together(t, IDS);
    await vi.waitFor(() => expect(t.runs.at(-1)).toMatchObject({ where: 'main' }), WAIT);
    // A person messages a1: it works again. Its run ends although main's is still going (an archive would wait for this).
    t.verification.noteUserAction('a1');
    t.update('a1', { status: 'running' });
    await t.checks.cancelAndWait('a1');
    expect(t.checks.isRunning('a1')).toBe(false);
    t.commit('a1', 'fix.txt', 'a fix\n');
    t.submit('a1');
    await vi.waitFor(() => expect(t.live.get('a1')!.checksRun?.state).toBe('queued'), WAIT);
    // The others were batched again without it, and wait for the same run on main.
    await vi.waitFor(() => expect(t.batchEnds.filter((e) => e.outcome === 'cancelled')).toEqual([{ outcome: 'cancelled', size: 4, runs: 1 }]), WAIT);
    go();
    await verified(t, ['a1', 'a2', 'a4']);
    await vi.waitFor(() => expect(t.checkFailures()).toEqual(['a3']), WAIT);
    expect(t.sent).toHaveLength(1);
    expectOwnFailuresOnly(t);
    expect(t.batchRuns().map((r) => r.files)).toContainEqual(['a2', 'a3', 'a4']);
    expect(t.runs.filter((r) => r.where === 'main')).toHaveLength(2);
  });

  it('a member cancelled while others are checked leaves the search; the rest are still judged', async () => {
    const t = await setup({ agents: IDS, fails: (_w, files) => files.includes('a3') });
    const go = await firstHalfHeld(t);
    t.verification.noteUserAction('a3');
    go();
    await verified(t, ['a1', 'a2', 'a4']);
    expect(t.sent).toEqual([]);
    expect(t.comments).toEqual([]);
  });

  it('a member whose worktree changes while its half is checked leaves the search and runs alone; the rest are still judged', async () => {
    const t = await setup({ agents: IDS, fails: (_w, files) => files.includes('a3') });
    const go = await firstHalfHeld(t);
    const wt = t.live.get('a2')!.worktreePath!;
    writeFileSync(join(wt, 'later.txt'), 'a person edited this\n');
    t.gateBatches.noteWorktreeChanged(wt);
    // The half stops (a group of a failed batch sends no event of its own).
    await vi.waitFor(() => expect(t.live.get('a1')!.checksRun?.together).toBeUndefined(), WAIT);
    go();
    await verified(t, ['a1', 'a2', 'a4']);
    await vi.waitFor(() => expect(t.checkFailures()).toEqual(['a3']), WAIT);
    expect(runsAfter(t)).toContain('a2:a2');
    // One event for the batch, when its hunt is over: the stopped half's run counts too.
    await vi.waitFor(() => expect(t.batchEnds).toEqual([{ outcome: 'culprit_found', size: 4, runs: 6 }]), WAIT);
    expectOwnFailuresOnly(t);
    expect(t.comments).toEqual([]);
  });

  it('a member edited while it waits is not checked with the others of the failed batch', async () => {
    const t = await setup({ agents: IDS, fails: (_w, files) => files.includes('a1') });
    const go = await firstHalfHeld(t);
    writeFileSync(join(t.live.get('a4')!.worktreePath!, 'later.txt'), 'a person edited this\n');
    go();
    await verified(t, ['a2', 'a3', 'a4']);
    await vi.waitFor(() => expect(t.checkFailures()).toEqual(['a1']), WAIT);
    // a1 is found; of the rest, a4 is other work by now.
    expect(runsAfter(t).slice(0, 3)).toEqual(['main', 'batch:a1+a2', 'a1:a1']);
    expect(runsAfter(t).slice(3).sort()).toEqual(['a4:a4', 'batch:a2+a3']);
  });

  it('the member that broke it is fixed while it waits: its pass says nothing about the batch, so nobody is said to fail only together', async () => {
    const t = await setup({ agents: IDS, fails: (_w, files) => files.includes('a3') });
    const go = await firstHalfHeld(t);
    rmSync(join(t.live.get('a3')!.worktreePath!, 'a3.txt'));
    go();
    await verified(t, IDS);
    expect(t.sent).toEqual([]);
    expect(t.comments).toEqual([]);
    expect(IDS.some((id) => t.gateBatches.landsAlone(t.live.get(id)!, t.live.get(id)!.verification!.fingerprint!))).toBe(false);
  });

  it('two that fail only together, one of which fails another check on its own: no word on its card about passing', async () => {
    const t = await setup({ agents: ['a1', 'a2'], fails: (where, files, command) => (command === 'pnpm lint' ? where === 'a1' : files.length === 2) });
    await together(t, ['a1', 'a2']);
    await verified(t, ['a2']);
    await vi.waitFor(() => expect(t.checkFailures()).toEqual(['a1']), WAIT);
    expect(t.sent[0]!.msg).toMatchObject({ failed: [{ name: 'pnpm lint' }] });
    expect(t.comments).toEqual([{ id: 'a2', text: 'pnpm test passes for this work, but failed when it was checked together with “Agent a1”. oIDE lands it one at a time, not checked together with other work.' }]);
  });
});
