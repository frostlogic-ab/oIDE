import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { vi } from 'vitest';
import { worktreeFingerprint } from '@oide/git';
import { openStore } from '@oide/store';
import type { AgentSummary, AgentVerification, ChecksRunCheck, LocalLandingStatus, ProjectCheck, Settings, UserMessage } from '@oide/protocol';
import { CheckedTrees } from './checked-trees.js';
import { checksHash, type GateBatchMemberEnd } from './checks.js';
import { GateBatchService } from './gate-batch.js';
import { GitService, LandingChanged } from './git.js';
import { LandedNoticeService, type BaseMove } from './landed-notice.js';
import { LandingChecksService } from './landing-checks.js';
import { LocalLandingService, type LandingBatchDeps, type LandingBatchOutcome, type LocalLandingOutcome } from './local-landing.js';
import { PeersService } from './peers.js';
import { VerificationService } from './verification.js';

/**
 * The end-to-end setup of the local landing tests (local-landing.test.ts, local-landing-batch.test.ts): real
 * repositories and the real GitService, verification gate and landing worktree; only the check commands are fakes.
 */

const dirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];
/** Each test file that uses `setup` calls this in its `afterEach`. */
export async function cleanUp(): Promise<void> {
  vi.unstubAllEnvs();
  // Disposed even when a test failed, so no git process holds a folder open (Windows) when it is removed.
  for (const d of disposers.splice(0)) await d().catch(() => undefined);
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A folder Windows still holds is left to the OS temp cleanup.
    }
  }
}
/**
 * Genuinely slow (wiki testing.md, Load and flakes): each case builds an origin, a main checkout and two or
 * three worktrees, merges, runs the gate and pushes to a local bare origin (git-receive-pack through MSYS
 * sh.exe on Windows, 1-2 s a push even idle). 5-14 s a case idle, 3-4 times that when the machine is busy.
 * The waits poll a state (never a fixed sleep) and return as soon as it holds.
 */
export const WAIT = { timeout: 240_000, interval: 50 };

export const run = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
export const configure = (cwd: string) => {
  run(cwd, 'config', 'user.name', 't');
  run(cwd, 'config', 'user.email', 't@t.invalid');
  run(cwd, 'config', 'commit.gpgsign', 'false');
};

/**
 * A git with no identity of its own, whatever this computer has: an own global config that also stops git from making one
 * up from the user and host name. `setIdentity` runs the two commands the hold shows. Call it before `setup`, which
 * then takes `identity: false`.
 */
export function withoutGitIdentity(): { setIdentity: () => void } {
  const home = mkdtempSync(join(tmpdir(), 'oide-landing-home-'));
  dirs.push(home);
  const config = join(home, 'gitconfig');
  writeFileSync(config, '[user]\n\tuseConfigOnly = true\n');
  vi.stubEnv('GIT_CONFIG_GLOBAL', config);
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) vi.stubEnv(k, undefined);
  return {
    setIdentity: () => {
      run(home, 'config', '--global', 'user.name', 'Your Name');
      run(home, 'config', '--global', 'user.email', 'you@example.com');
    },
  };
}

export interface Opts {
  /** False: the repository's own config has no identity either once it is set up (`withoutGitIdentity`). */
  identity?: boolean;
  /** The queue's clock (default the real one). */
  now?: () => number;
  on?: boolean;
  push?: boolean;
  /** Agents to start, oldest first, each committing `<id>.txt` on its own branch. */
  agents?: string[];
  /** The project's checks: fail for this agent when its worktree holds this file. */
  failWhen?: { agent: string; file: string };
  /** The gate's base comparison: every failed check fails on main too (`base-failing`). */
  baseFails?: boolean;
  needsPerson?: string[];
  cardClosed?: string[];
  /** The project declares accepted checks (default true). */
  hasChecks?: boolean;
  /** Agents that fix a failing main (Fix main on its own). */
  fixers?: string[];
  /** Agents whose work a gate batch found to fail only together with other work (GateBatchService.landsAlone). */
  landsAlone?: string[];
  /** Agents under Autopilot (a board card). */
  autopilot?: string[];
  /** Agents a person started from a card on a board with Autopilot on (work that lands on its own). */
  onAutopilotBoard?: string[];
  /** Settings › Agents › Keep branches current with main. */
  keepCurrent?: boolean;
  /** The verification gate is on (default true). */
  gate?: boolean;
  /** `onConflicts` as core wires it (the gate's conflict round with Ask to resolve › keep-current); a function replaces it. */
  onConflicts?: 'gate' | ((id: string) => Promise<boolean>);
  /** The base commit also has a committed `.oide/config.json` (`{ "version": 1 }`), as a real project does. */
  oideConfig?: boolean;
  /** Runs once, right after the queue's last check before a landing commit is built (the remote may move here). */
  beforeLand?: () => void;
  /** Check up to this many Verified changes together (ADR 0038, Batches), with the real landing worktree. Absent: no batches. */
  batch?: number;
  /** A batch's one check: the agents' files on the tree it runs on, and its folder. False fails it. */
  batchCheck?: (files: string[], dir: string) => boolean | Promise<boolean>;
  /** Running agents (not in the queue), each with an uncommitted edit of `file` in its own worktree. */
  running?: Array<{ id: string; file: string }>;
  /**
   * Never check the same tree twice (checked-trees.ts): gate batches (`gateBatch`, their own worktree and fake check,
   * counted in `gateTrees`) and landing batches keep their passed answers in one store, and landing reuses them.
   */
  trees?: boolean;
  /** The gate's check of an agent waits for this before it looks at the worktree (a re-check held up by the machine). */
  checksWait?: (id: string) => Promise<void> | undefined;
}

export async function setup(opts: Opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'oide-landing-'));
  dirs.push(root);
  const bare = join(root, 'origin.git');
  const main = join(root, 'main');
  run(root, 'init', '-q', '--bare', '-b', 'main', bare);
  run(root, 'init', '-q', '-b', 'main', main);
  configure(main);
  writeFileSync(join(main, 'base.txt'), 'base\n');
  if (opts.oideConfig) {
    mkdirSync(join(main, '.oide'));
    writeFileSync(join(main, '.oide', 'config.json'), '{\n  "version": 1\n}\n');
  }
  run(main, 'add', '-A');
  run(main, 'commit', '-q', '-m', 'base');
  run(main, 'remote', 'add', 'origin', bare);
  run(main, 'push', '-q', '-u', 'origin', 'main');

  const live = new Map<string, AgentSummary>();
  const merged: string[] = [];
  let t = 1000;
  for (const id of opts.agents ?? ['a1', 'a2']) {
    const wt = join(root, `wt-${id}`);
    run(main, 'worktree', 'add', '-q', '-b', `oide/${id}`, wt, 'main');
    writeFileSync(join(wt, `${id}.txt`), `${id} work\n`);
    run(wt, 'add', '-A');
    run(wt, 'commit', '-q', '-m', `${id} work`);
    const fingerprint = (await worktreeFingerprint(wt)).slice(0, 100);
    const verification: AgentVerification = { state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'off', fingerprint, startedAt: t, finishedAt: ++t };
    const autopilot = (opts.autopilot ?? []).includes(id) ? { autopilot: { boardId: 'b1', cardId: `c-${id}` } } : {};
    live.set(id, { id, projectId: 'p1', title: `Agent ${id}`, status: 'ready-for-review', mode: 'auto', model: 'opus', workIn: 'worktree-from-main', branch: `oide/${id}`, baseRef: 'main', worktreePath: wt, verification, ...autopilot } as AgentSummary);
  }
  for (const r of opts.running ?? []) {
    const wt = join(root, `wt-${r.id}`);
    run(main, 'worktree', 'add', '-q', '-b', `oide/${r.id}`, wt, 'main');
    writeFileSync(join(wt, r.file), `${r.id} is editing this\n`);
    live.set(r.id, { id: r.id, projectId: 'p1', title: `Agent ${r.id}`, status: 'running', mode: 'auto', model: 'opus', workIn: 'worktree-from-main', branch: `oide/${r.id}`, baseRef: 'main', worktreePath: wt } as AgentSummary);
  }

  if (opts.identity === false) for (const k of ['user.name', 'user.email']) run(main, 'config', '--unset', k);

  const settings = {
    agents: {
      fetchIntervalMinutes: 10,
      cleanup: 'after-7-days',
      autoFixPrs: { conflicts: true, ci: true },
      verification: { checks: opts.gate ?? true, reviewer: false, maxRounds: 3, reviewerCli: 'other' },
      landing: { mode: (opts.on ?? true) ? { p1: 'merge_main' } : {}, autoMerge: {}, localMerge: { p1: { push: opts.push ?? false } }, keepCurrent: opts.keepCurrent ?? false, batch: { p1: opts.batch ?? 1 } },
    },
  } as unknown as Settings;
  const project = { id: 'p1', name: 'P', path: main, trusted: true };
  const kv = new Map<string, unknown>();
  const kvApi = { get: <T>(k: string) => kv.get(k) as T | undefined, set: (k: string, v: unknown) => void kv.set(k, v), delete: (k: string) => void kv.delete(k), keys: () => [...kv.keys()] };
  const notices: Array<{ level: string; message: string; agentId?: string; revert?: { mergeId: string } }> = [];
  const tracked: LocalLandingOutcome[] = [];
  const trackedGated: Array<boolean | undefined> = [];
  const sent: Array<{ id: string; msg: UserMessage }> = [];
  /** Per agent: whether each check run saw every earlier agent's file (the tree it ran on). */
  const checkedTrees: Array<{ agent: string; files: string[] }> = [];

  // oIDE's own database for what it wrote to the project's .oide settings files (SettingsService, OideFilesWritten).
  const store = openStore(':memory:');
  /** Every move of a branch agents land on (GitService.onBaseMoved), and the landed notices it sent. */
  const moves: BaseMove[] = [];
  const landedSent: Array<{ id: string; msg: UserMessage }> = [];
  const noticesPending: Array<Promise<number>> = [];
  const git = new GitService({
    ctx: { log: { debug: () => {}, warn: () => {}, error: () => {} }, emit: () => true } as never,
    store: { ui: { kv: kvApi }, agents: { archivedWorktrees: () => [] }, oideWrites: store.oideWrites } as never,
    settings: { get: () => settings, onChange: () => () => {} } as never,
    worktrees: {} as never,
    projects: { get: () => project, require: () => project, list: () => [project] } as never,
    agents: {
      list: () => [...live.values()],
      get: (id) => live.get(id),
      setDiff: (id, d) => {
        const a = live.get(id);
        if (a) live.set(id, { ...a, diff: d } as AgentSummary);
      },
      setBaseConflict: (id, c) => update(id, { baseConflict: c }),
      setMergeConflict: (id, m) => update(id, { mergeConflict: m }),
      setKeptBoth: (id, k) => update(id, { keptBoth: k }),
      send: async (id, msg) => void sent.push({ id, msg }),
    },
    archiveMerged: async (id) => {
      merged.push(id);
      live.delete(id);
      landing.poke();
    },
    removeWorktreeOf: async () => false,
    gh: { available: async () => false } as never,
    onBaseMoved: (m) => {
      moves.push(m);
      noticesPending.push(landedNotices.baseMoved(m));
    },
  });
  const peers = new PeersService({ agents: () => [...live.values()], projectPath: () => main, cardTitle: () => undefined });
  const landedNotices: LandedNoticeService = new LandedNoticeService({
    peers,
    agent: (id) => live.get(id),
    projectPath: () => main,
    trusted: () => true,
    enabled: () => true,
    landsOn: (a) => git.landingRef(a),
    send: (id, msg) => void landedSent.push({ id, msg }),
  });
  git.inLandingBatch = (id) => landing.inBatch(id);
  git.onAutopilotBoard = (id) => (opts.onAutopilotBoard ?? []).includes(id);

  /** A summary change, as the supervisor publishes it (undefined removes the key). */
  const update = (id: string, patch: Partial<AgentSummary>) => {
    const a = live.get(id);
    if (!a) return;
    const next = { ...a, ...patch } as AgentSummary;
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete (next as Record<string, unknown>)[k];
    live.set(id, next);
    verification.noteSummary(next);
    landing.poke();
  };
  const files = (wt: string) => ['a1', 'a2', 'a3'].filter((f) => existsSync(join(wt, `${f}.txt`)));
  const verification: VerificationService = new VerificationService({
    settings: { get: () => settings },
    agents: {
      get: (id) => live.get(id),
      spec: () => undefined,
      list: () => [...live.values()],
      send: (id, msg) => {
        sent.push({ id, msg });
      },
      setVerification: (id, v) => {
        const a = live.get(id);
        if (!a) return;
        const { verification: _old, ...rest } = a;
        live.set(id, (v ? { ...rest, verification: v } : rest) as AgentSummary);
        verification.noteSummary(live.get(id)!);
        landing.poke();
      },
    },
    projects: { get: () => project },
    checks: {
      planned: async () => ({ run: true }),
      run: async (id) => {
        await opts.checksWait?.(id);
        const a = live.get(id)!;
        const seen = files(a.worktreePath!);
        checkedTrees.push({ agent: id, files: seen });
        const fail = opts.failWhen && opts.failWhen.agent === id && existsSync(join(a.worktreePath!, opts.failWhen.file));
        const checks: ChecksRunCheck[] = [{ id: 'test', name: 'pnpm test', status: fail ? 'failed' : 'passed', exitCode: fail ? 1 : 0 }];
        live.set(id, { ...a, checksRun: { state: 'done', trigger: 'submit', startedAt: 1, finishedAt: 2, checks } } as AgentSummary);
      },
      idle: async () => {},
      cancel: () => true,
      output: async () => ({ text: 'expected a1 to be compatible' }),
    },
    reviewer: { whyNot: () => undefined, start: async () => ({}), cancel: async () => {}, onEnded: () => () => {} },
    sendFeedback: () => true,
    fingerprint: async (id) => {
      const wt = live.get(id)?.worktreePath;
      return wt && existsSync(wt) ? worktreeFingerprint(wt) : undefined;
    },
    notifyReady: () => {},
    onVerified: () => landing.poke(),
    ...(opts.baseFails ? { base: { compare: async (_id: string, ids: string[]) => ({ sha: 'b'.repeat(40), failing: ids }) } } : {}),
  });

  const verified = async (id: string) => {
    const a = live.get(id);
    const v = a?.verification;
    if (v?.state !== 'verified' || !v.fingerprint || !a?.worktreePath) return undefined;
    const now = (await worktreeFingerprint(a.worktreePath)).slice(0, 100);
    return now === v.fingerprint ? v.fingerprint : undefined;
  };
  const statuses: LocalLandingStatus[] = [];
  const mergedHook: string[] = [];
  const held: Array<{ reason?: string; queued?: number }> = [];
  const logs: Array<{ msg: string; data: unknown }> = [];
  /** `checkout_followed` / `checkout_behind` (push on), apart from what the queue did with work. */
  const checkout: LocalLandingOutcome[] = [];
  let beforeLand = opts.beforeLand;
  /** Batches: the trees checked, how each batch ended, and the pushes or fast-forwards made for them. */
  const batchTrees: string[][] = [];
  const batchEnds: Array<{ outcome: LandingBatchOutcome; size: number; reused?: true }> = [];
  /** The project's accepted checks (`setChecks` changes them, as a person accepting a new list would). */
  let checksList: ProjectCheck[] = [{ id: 'test', name: 'pnpm test', command: 'pnpm test', timeoutSec: 60 }];
  const setChecks = (list: ProjectCheck[]) => void (checksList = list);
  const listInfo = () => ({ checks: checksList, accepted: true, acceptedBefore: true, trusted: true, hash: checksHash(checksList), exists: true, errors: [], declared: true });
  const trees = opts.trees ? new CheckedTrees({ kv: kvApi, project: () => project, setup: async () => undefined }) : undefined;
  /** Gate batches: the trees their one check ran on (the agents' files there). */
  const gateTrees: string[][] = [];
  const gateChecks = new LandingChecksService({
    userDataDir: join(root, 'user-data'),
    folder: 'gate-batches',
    project: () => project,
    checks: async () => listInfo(),
    setup: async () => undefined,
    run: async (dir) => {
      gateTrees.push(files(dir));
      return { exitCode: 0, signal: null };
    },
    ...(trees ? { trees: { store: trees, source: 'gate-batch' as const } } : {}),
  });
  const gateBatches = new GateBatchService({
    settings: () => settings,
    kv: { ...kvApi, delete: (k: string) => kv.delete(k) },
    agent: (id) => live.get(id),
    agents: () => [...live.values()],
    agentsRunning: () => [...live.values()].filter((a) => a.status === 'running').length,
    list: async () => listInfo(),
    check: (projectId, sha, signal, o) => gateChecks.check(projectId, sha, signal, o),
    supported: (projectId) => git.canBatch(projectId),
    target: (projectId, base) => git.landingHead(projectId, base, opts.push ?? false),
    stack: (id, o) => git.stackForBatch(id, o),
    fingerprint: async (id) => {
      const wt = live.get(id)?.worktreePath;
      return wt && existsSync(wt) ? worktreeFingerprint(wt) : undefined;
    },
    needsPerson: async (id) => (opts.needsPerson ?? []).includes(id),
    fixesMain: (id) => (opts.fixers ?? []).includes(id),
  });
  /** Check these agents' submissions together, as ChecksService hands a gate batch to GateBatchService. */
  const gateBatch = (ids: string[]): Promise<Map<string, GateBatchMemberEnd>> =>
    gateBatches.run(
      'p1',
      ids.map((agentId) => ({ agentId, hash: checksHash(checksList), signal: new AbortController().signal })),
      { signal: new AbortController().signal, onRow: () => {} },
    );
  const landingChecks = new LandingChecksService({
    userDataDir: join(root, 'user-data'),
    project: () => project,
    checks: async () => listInfo(),
    ...(trees ? { trees: { store: trees, source: 'landing-batch' as const } } : {}),
    setup: async () => undefined,
    run: async (dir, _command, o) => {
      const seen = files(dir);
      batchTrees.push(seen);
      const stopped = new Promise<'stopped'>((resolve) => o?.signal?.addEventListener('abort', () => resolve('stopped'), { once: true }));
      const ok = await Promise.race([Promise.resolve(opts.batchCheck?.(seen, dir) ?? true), stopped]);
      if (ok === false) o?.onOutput?.('AssertionError: expected a1 to be compatible\n', 'stdout');
      return { exitCode: ok === true ? 0 : 1, signal: null };
    },
  });
  const landing: LocalLandingService = new LocalLandingService({
    settings: () => settings,
    kv: kvApi,
    project: (id) => (id === 'p1' ? project : undefined),
    agents: () => [...live.values()],
    agent: (id) => live.get(id),
    verified,
    needsPerson: async (id) => (opts.needsPerson ?? []).includes(id),
    cardClosed: async (id) => (opts.cardClosed ?? []).includes(id),
    hasChecks: async () => opts.hasChecks ?? true,
    fixesMain: (id) => (opts.fixers ?? []).includes(id),
    landsAlone: (a, fp) => (opts.landsAlone ?? []).includes(a.id) && live.get(a.id)?.verification?.fingerprint === fp,
    onMerged: (_projectId, agentId) => void mergedHook.push(agentId),
    landsOnItsOwn: (a) => git.landsOnItsOwn(a),
    // As core wires it: the worktree's HEAD is the tip of another remote branch (a PR opened before the agent).
    pushedElsewhere: async (id) => Boolean(await git.notePushedTo(id)),
    ...(opts.onConflicts === 'gate'
      ? { onConflicts: (id: string) => verification.conflictRound(id, () => git.askToResolve(id, live.get(id)?.baseConflict ? 'keep-current' : 'merge')) }
      : opts.onConflicts
        ? { onConflicts: opts.onConflicts }
        : {}),
    git: {
      mainCheck: (projectId, base, push) => git.landingTarget(projectId, base, push),
      branchHas: (id, sha) => git.branchHas(id, sha),
      filesState: (projectId, files) => git.mainFilesState(projectId, files),
      mergeMainIn: (id, base, sha, ref) => git.mergeMainIntoBranch(id, base, sha, ref),
      land: (id, o) =>
        git.landCommit(id, {
          ...o,
          beforeMerge: async () => {
            const ok = await o.beforeMerge();
            const hook = beforeLand;
            beforeLand = undefined;
            if (ok) hook?.();
            return ok;
          },
        }),
      identityMissing: (projectId) => git.identityMissing(projectId),
      targetHead: (projectId, base, push) => git.landingHead(projectId, base, push),
      checkoutBehind: (projectId, base, sha) => git.checkoutBehind(projectId, base, sha),
      revert: (projectId, sha, push, base) => git.revertLocalMerge(projectId, sha, push, base),
    },
    ...(opts.batch
      ? {
          batch: {
            supported: (projectId) => git.canBatch(projectId),
            stack: (id, o) => git.stackForBatch(id, o),
            check: (projectId, sha, signal) => landingChecks.check(projectId, sha, signal),
            ...(trees ? { passedBefore: (projectId: string, sha: string) => landingChecks.passedBefore(projectId, sha) } : {}),
            land: (projectId, o) =>
              git.landBatch(projectId, {
                ...o,
                beforeMerge: async () => {
                  const ok = await o.beforeMerge();
                  const hook = beforeLand;
                  beforeLand = undefined;
                  if (ok) hook?.();
                  return ok;
                },
              }),
            retain: (ids) => landingChecks.retain(ids),
            track: (e) => void batchEnds.push({ outcome: e.outcome, size: e.size, ...(e.reused ? { reused: true } : {}) }),
          } satisfies LandingBatchDeps,
        }
      : {}),
    reverify: async (id) => {
      await verification.recheck(id);
      return verification.active(id);
    },
    gateActive: (id) => verification.active(id),
    isChanged: (err) => err instanceof LandingChanged,
    emit: (s) => void statuses.push(s),
    notify: (n) => void notices.push(n),
    track: (o, extra) => {
      // Holds are counted on their own (`held`): the outcomes below are what the queue did with work.
      if (o === 'held') return void held.push({ reason: extra?.reason, queued: extra?.queued });
      if (o === 'checkout_followed' || o === 'checkout_behind') return void checkout.push(o);
      tracked.push(o);
      trackedGated.push(extra?.gated);
    },
    log: { debug: () => {}, info: (msg: unknown, data: unknown) => void logs.push({ msg: String(msg), data }), warn: () => {} },
    ...(opts.now ? { now: opts.now } : {}),
    tickMs: 0,
  });

  /** Main's first-parent history in the project folder, newest first (subjects). */
  const mainLog = () => run(main, 'log', '--first-parent', '--format=%s').trim().split('\n');
  /** The same on origin. */
  const originLog = () => run(bare, 'log', '--first-parent', '--format=%s', 'main').trim().split('\n');
  const onOrigin = (path: string) => {
    try {
      return run(bare, 'show', `main:${path}`);
    } catch {
      return undefined;
    }
  };
  let disposed = false;
  const dispose = async () => {
    if (disposed) return;
    disposed = true;
    await landing.dispose();
    await landingChecks.dispose();
    await gateChecks.dispose();
    landedNotices.dispose();
    verification.dispose();
    await git.dispose();
    store.close();
  };
  disposers.push(dispose);
  const settleNotices = async () => (await Promise.all(noticesPending.splice(0))).reduce((n, x) => n + x, 0);
  return { root, main, bare, store, project, git, live, merged, settings, landing, verification, notices, tracked, trackedGated, held, checkout, logs, sent, checkedTrees, statuses, mainLog, originLog, onOrigin, mergedHook, update, dispose, moves, landedSent, settleNotices, landingChecks, batchTrees, batchEnds, gateBatch, gateTrees, setChecks, trees };
}

/** `id` also writes a1.txt, differently: merging main (once a1 landed) into it conflicts. Its Verified fingerprint follows. */
export async function conflictOnA1(t: Awaited<ReturnType<typeof setup>>, id: string): Promise<string> {
  const wt = t.live.get(id)!.worktreePath!;
  writeFileSync(join(wt, 'a1.txt'), `${id} says otherwise\n`);
  run(wt, 'add', '-A');
  run(wt, 'commit', '-q', '-m', `${id} touches a1.txt`);
  const a = t.live.get(id)!;
  t.live.set(id, { ...a, verification: { ...a.verification!, fingerprint: (await worktreeFingerprint(wt)).slice(0, 100) } } as AgentSummary);
  return wt;
}

/**
 * Another clone pushes a commit to origin (CI, a release PR), and (with `fetch`) the main checkout's fetch sees it:
 * main is behind its upstream. Returns the pushed commit.
 */
export function pushFromElsewhere(t: Awaited<ReturnType<typeof setup>>, fetch = true): string {
  const other = join(t.root, 'other');
  run(t.root, 'clone', '-q', t.bare, other);
  configure(other);
  writeFileSync(join(other, 'release.txt'), 'released\n');
  run(other, 'add', '-A');
  run(other, 'commit', '-q', '-m', 'release');
  run(other, 'push', '-q', 'origin', 'main');
  if (fetch) run(t.main, 'fetch', '-q', 'origin');
  return run(other, 'rev-parse', 'HEAD').trim();
}
