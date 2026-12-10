import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { worktreeFingerprint } from '@oide/git';
import { openStore } from '@oide/store';
import type { AgentSummary, AgentVerification, ChecksRunCheck, LocalLandingStatus, Settings, UserMessage } from '@oide/protocol';
import { saveProjectDesignRules } from './design-rules.js';
import { GitService, LandingChanged } from './git.js';
import { LandedNoticeService, type BaseMove } from './landed-notice.js';
import { PeersService } from './peers.js';
import { baseBranchOf, LocalLandingService, type LandResult, type LocalLandingOptions as LocalLandingServiceOptions, type LocalLandingOutcome } from './local-landing.js';
import { VerificationService } from './verification.js';

/**
 * Local landing (ADR 0038 amendments 2026-12-02 and 2026-12-10) end to end on real repositories: an origin, the
 * project's main checkout and one worktree per agent; the real GitService (the merge commit built with git, the
 * push, the checkout following, revert) and the real verification gate, whose "checks" read the worktree they run in.
 */

const dirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];
afterEach(async () => {
  // Disposed even when a test failed, so no git process holds a folder open (Windows) when it is removed.
  for (const d of disposers.splice(0)) await d().catch(() => undefined);
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // A folder Windows still holds is left to the OS temp cleanup.
    }
  }
});
/**
 * Genuinely slow (wiki testing.md, Load and flakes): each case builds an origin, a main checkout and two or
 * three worktrees, merges, runs the gate and pushes to a local bare origin (git-receive-pack through MSYS
 * sh.exe on Windows, 1-2 s a push even idle). 5-14 s a case idle, 3-4 times that when the machine is busy.
 * The waits poll a state (never a fixed sleep) and return as soon as it holds.
 */
const WAIT = { timeout: 240_000, interval: 50 };

const run = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const configure = (cwd: string) => {
  run(cwd, 'config', 'user.name', 't');
  run(cwd, 'config', 'user.email', 't@t.invalid');
  run(cwd, 'config', 'commit.gpgsign', 'false');
};

interface Opts {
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
  /** Running agents (not in the queue), each with an uncommitted edit of `file` in its own worktree. */
  running?: Array<{ id: string; file: string }>;
}

async function setup(opts: Opts = {}) {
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

  const settings = {
    agents: {
      fetchIntervalMinutes: 10,
      cleanup: 'after-7-days',
      autoFixPrs: { conflicts: true, ci: true },
      verification: { checks: opts.gate ?? true, reviewer: false, maxRounds: 3, reviewerCli: 'other' },
      landing: { mode: (opts.on ?? true) ? { p1: 'merge_main' } : {}, autoMerge: {}, localMerge: { p1: { push: opts.push ?? false } }, keepCurrent: opts.keepCurrent ?? false },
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
      targetHead: (projectId, base, push) => git.landingHead(projectId, base, push),
      checkoutBehind: (projectId, base, sha) => git.checkoutBehind(projectId, base, sha),
      revert: (projectId, sha, push, base) => git.revertLocalMerge(projectId, sha, push, base),
    },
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
    landedNotices.dispose();
    verification.dispose();
    await git.dispose();
    store.close();
  };
  disposers.push(dispose);
  const settleNotices = async () => (await Promise.all(noticesPending.splice(0))).reduce((n, x) => n + x, 0);
  return { root, main, bare, store, project, git, live, merged, settings, landing, verification, notices, tracked, trackedGated, held, checkout, logs, sent, checkedTrees, statuses, mainLog, originLog, onOrigin, mergedHook, update, dispose, moves, landedSent, settleNotices };
}

/** `id` also writes a1.txt, differently: merging main (once a1 landed) into it conflicts. Its Verified fingerprint follows. */
async function conflictOnA1(t: Awaited<ReturnType<typeof setup>>, id: string): Promise<string> {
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
function pushFromElsewhere(t: Awaited<ReturnType<typeof setup>>, fetch = true): string {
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

describe('LocalLandingService (local landing, ADR 0038)', { timeout: 360_000 }, () => {
  it('two Verified agents land one after the other; the second’s checks run on a tree that contains the first', async () => {
    const t = await setup({ push: true });
    t.landing.start();
    await vi.waitFor(() => expect(t.notices).toHaveLength(2), WAIT);
    expect(t.merged).toEqual(['a1', 'a2']);
    // a1 already held main: merged at once. a2 got main (with a1) merged in, and the checks ran on that tree.
    expect(t.checkedTrees).toEqual([{ agent: 'a2', files: ['a1', 'a2'] }]);
    expect(t.mainLog().slice(0, 2)).toEqual(['Merge oide/a2 (Agent a2)', 'Merge oide/a1 (Agent a1)']);
    expect(existsSync(join(t.main, 'a1.txt')) && existsSync(join(t.main, 'a2.txt'))).toBe(true);
    // Pushed after each merge (and push is on): origin has both.
    expect(t.onOrigin('a1.txt')).toBe('a1 work\n');
    expect(t.onOrigin('a2.txt')).toBe('a2 work\n');
    expect(t.tracked).toEqual(['pushed', 'pushed']);
    expect(t.notices.map((n) => n.message)).toEqual(['Merged Agent a1 into main and pushed it (verified).', 'Merged Agent a2 into main and pushed it (verified).']);
    expect(t.notices.every((n) => n.revert?.mergeId)).toBe(true);
    // Never a rebase: a2's own commit is still on its branch, under the merge of main.
    expect(run(t.main, 'log', '--format=%s', 'oide/a2').split('\n')).toContain('a2 work');
    await t.dispose();
  });

  it('a fixer of a failing main merges first, ahead of older Verified work, and each merge is reported', async () => {
    const t = await setup({ fixers: ['a2'] });
    t.landing.start();
    await vi.waitFor(() => expect(t.notices).toHaveLength(2), WAIT);
    expect(t.merged).toEqual(['a2', 'a1']);
    expect(t.mergedHook).toEqual(['a2', 'a1']);
    await t.dispose();
  });

  it('a check that fails on the merged tree stops the queue for that agent, sends it back as a gate round, and the queue moves on', async () => {
    const t = await setup({ agents: ['a1', 'a2', 'a3'], failWhen: { agent: 'a2', file: 'a1.txt' } });
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged', 'checks_failed', 'merged']), WAIT);
    expect(t.merged).toEqual(['a1', 'a3']);
    // a2's checks failed with main (a1) merged in: a check-failure went back to it, round 1.
    expect(t.sent).toEqual([{ id: 'a2', msg: expect.objectContaining({ kind: 'check-failure', round: 1 }) }]);
    expect(t.live.get('a2')?.verification).toMatchObject({ state: 'fixing', fixing: 'checks', round: 1 });
    expect(existsSync(join(t.main, 'a2.txt'))).toBe(false);
    expect(t.tracked).toEqual(['merged', 'checks_failed', 'merged']);
    expect(t.notices.find((n) => n.agentId === 'a2')?.message).toMatch(/did not pass its checks with main merged in.*sent back/);
    // a3's checks ran on main with a1 in it, not a2.
    expect(t.checkedTrees.find((c) => c.agent === 'a3')?.files).toEqual(['a1', 'a3']);
    await t.dispose();
  });

  it('work an agent pushed to a pull request opened before it is never merged into main; the others land', async () => {
    const t = await setup();
    // a1 was asked to fix PR #150's conflicts: it pushed its HEAD to that PR's branch, not to oide/a1.
    run(t.live.get('a1')!.worktreePath!, 'push', '-q', 'origin', 'HEAD:feat/roles');
    t.landing.start();
    await vi.waitFor(() => expect(t.merged).toEqual(['a2']), WAIT);
    await t.landing.evaluate();
    expect(t.merged).toEqual(['a2']);
    expect(existsSync(join(t.main, 'a1.txt'))).toBe(false);
    expect(t.landing.status().projects[0]!.queued).not.toContain('a1');
    await t.dispose();
  });

  it('nothing is merged with the switch off', async () => {
    const t = await setup({ on: false });
    const before = t.mainLog();
    await t.landing.evaluate();
    await t.landing.evaluate();
    expect(t.mainLog()).toEqual(before);
    expect(t.merged).toEqual([]);
    expect(t.landing.status().projects).toEqual([]);
    await t.dispose();
  });

  it('nothing is merged for needs-person work, work whose card is in Won’t do, or work that changed since it was verified', async () => {
    const t = await setup({ agents: ['a1', 'a2', 'a3'], needsPerson: ['a1'], cardClosed: ['a2'] });
    // a3 changed after it was verified (an uncommitted edit): not the verified work.
    writeFileSync(join(t.live.get('a3')!.worktreePath!, 'a3.txt'), 'edited\n');
    const before = t.mainLog();
    await t.landing.evaluate();
    await t.landing.evaluate();
    expect(t.mainLog()).toEqual(before);
    expect(t.merged).toEqual([]);
    expect(t.checkedTrees).toEqual([]);
    // And work the gate itself ended needs-person never enters the queue.
    const a = t.live.get('a1')!;
    t.live.set('a1', { ...a, verification: { ...a.verification!, state: 'needs-person' } } as AgentSummary);
    expect(t.landing.status().projects[0]!.queued).not.toContain('a1');
    // Nor does work whose declared checks did not run (checks-missing), on the same fingerprint.
    t.live.set('a1', { ...a, verification: { ...a.verification!, state: 'checks-missing', missing: 'not-run' } } as AgentSummary);
    expect(t.landing.status().projects[0]!.queued).not.toContain('a1');
    await t.dispose();
  });

  it('main fails the same check (base-failing): not merged, nothing sent back, an info note, and the queue moves on', async () => {
    const t = await setup({ agents: ['a1', 'a2', 'a3'], failWhen: { agent: 'a2', file: 'a1.txt' }, baseFails: true });
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged', 'checks_failed', 'merged']), WAIT);
    expect(t.merged).toEqual(['a1', 'a3']);
    expect(t.sent).toEqual([]);
    expect(t.live.get('a2')?.verification).toMatchObject({ state: 'base-failing', base: { failing: ['pnpm test'] } });
    expect(existsSync(join(t.main, 'a2.txt'))).toBe(false);
    const note = t.notices.find((n) => n.agentId === 'a2');
    expect(note).toMatchObject({ level: 'info' });
    expect(note?.message).toMatch(/^Main fails pnpm test too, so oIDE did not merge .+\. It waits until main passes\.$/);
    await t.dispose();
  });

  it('an untracked file in the project folder holds nothing and is left as it is; Pause stops the next step', async () => {
    const t = await setup();
    t.landing.setPaused(true);
    writeFileSync(join(t.main, 'scratch.txt'), 'mine\n');
    await t.landing.evaluate();
    expect(t.merged).toEqual([]);
    expect(t.landing.status()).toMatchObject({ paused: true, projects: [{ holding: 'paused', queued: ['a1', 'a2'] }] });
    t.landing.setPaused(false);
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged', 'merged']), WAIT);
    expect(t.merged).toEqual(['a1', 'a2']);
    expect(readFileSync(join(t.main, 'scratch.txt'), 'utf8')).toBe('mine\n');
    expect(run(t.main, 'status', '--porcelain')).toBe('?? scratch.txt\n');
    expect(t.landing.status().projects[0]?.holding).toBeUndefined();
    await t.dispose();
  });

  it('push off: a merge in progress where main is checked out holds the queue, naming its files; aborted, the queue goes on', async () => {
    const t = await setup();
    // A person's merge in the project folder stopped on a conflict.
    run(t.main, 'checkout', '-q', '-b', 'side');
    writeFileSync(join(t.main, 'base.txt'), 'side\n');
    run(t.main, 'commit', '-q', '-am', 'side');
    run(t.main, 'checkout', '-q', 'main');
    writeFileSync(join(t.main, 'base.txt'), 'mine\n');
    run(t.main, 'commit', '-q', '-am', 'mine');
    expect(() => run(t.main, 'merge', '-q', 'side')).toThrow();
    await t.landing.evaluate();
    await t.landing.evaluate();
    expect(t.merged).toEqual([]);
    const p = t.landing.status().projects[0]!;
    expect(p).toMatchObject({ holding: 'main_dirty', holdingDetail: { files: ['base.txt'] }, queued: ['a1', 'a2'] });
    expect(t.held).toEqual([{ reason: 'main_dirty', queued: 2 }]);
    expect(t.logs[0]).toEqual({ msg: 'Landing hold started: main has local changes', data: { project: 'p1', reason: 'main_dirty', files: ['base.txt'], queued: 2 } });
    run(t.main, 'merge', '--abort');
    t.landing.poke();
    await vi.waitFor(() => expect(t.merged).toEqual(['a1', 'a2']), WAIT);
    await t.dispose();
  });

  it('push off: a rebase in progress on main in the project folder holds the queue, and main is never moved under it', async () => {
    const t = await setup();
    // A person rebases main onto a side branch and stops on a conflict: HEAD is detached, main still the old commit.
    run(t.main, 'checkout', '-q', '-b', 'side');
    writeFileSync(join(t.main, 'base.txt'), 'side\n');
    run(t.main, 'commit', '-q', '-am', 'side');
    run(t.main, 'checkout', '-q', 'main');
    writeFileSync(join(t.main, 'base.txt'), 'mine\n');
    run(t.main, 'commit', '-q', '-am', 'mine');
    const main = run(t.main, 'rev-parse', 'main').trim();
    expect(() => run(t.main, 'rebase', 'side')).toThrow();
    await t.landing.evaluate();
    await t.landing.evaluate();
    expect(t.merged).toEqual([]);
    expect(t.landing.status().projects[0]).toMatchObject({ holding: 'main_dirty', queued: ['a1', 'a2'] });
    expect(run(t.main, 'rev-parse', 'main').trim()).toBe(main);
    run(t.main, 'rebase', '--abort');
    t.landing.poke();
    await vi.waitFor(() => expect(t.merged).toEqual(['a1', 'a2']), WAIT);
    expect(run(t.main, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('main');
    await t.dispose();
  });

  it('acceptance: push off, the main checkout on another branch: main moves to the merge commit with update-ref, the checkout is untouched', async () => {
    const t = await setup({ agents: ['a1'] });
    const oldMain = run(t.main, 'rev-parse', 'main').trim();
    run(t.main, 'checkout', '-q', '-b', 'feature/x');
    writeFileSync(join(t.main, 'wip.txt'), 'wip\n');
    const head = run(t.main, 'rev-parse', 'HEAD').trim();
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged']), WAIT);
    const merge = run(t.main, 'rev-parse', 'main').trim();
    expect(run(t.main, 'rev-list', '--parents', '-n', '1', merge).trim().split(' ')).toEqual([merge, oldMain, run(t.main, 'rev-parse', 'oide/a1').trim()]);
    expect(run(t.main, 'reflog', '-1', '--format=%gs', 'main').trim()).toBe('oIDE local landing');
    // The project folder is as it was: same branch, same HEAD, the untracked file there.
    expect(run(t.main, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('feature/x');
    expect(run(t.main, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(run(t.main, 'status', '--porcelain')).toBe('?? wip.txt\n');
    expect(t.landing.status().projects[0]?.holding).toBeUndefined();
    // Landed notices name the branch that moved.
    expect(t.moves).toContainEqual(expect.objectContaining({ ref: 'main', from: oldMain, to: merge }));
    await t.dispose();
  });

  it('acceptance: the landed merge commit is the verified tree, on the old target and the pinned branch commit, with the message Merge writes', async () => {
    const t = await setup({ agents: ['a1'] });
    const oldMain = run(t.main, 'rev-parse', 'main').trim();
    const pinned = run(t.main, 'rev-parse', 'oide/a1').trim();
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged']), WAIT);
    const merge = run(t.main, 'rev-parse', 'main').trim();
    expect(run(t.main, 'rev-parse', `${merge}^{tree}`)).toBe(run(t.main, 'rev-parse', `${pinned}^{tree}`));
    expect(run(t.main, 'rev-list', '--parents', '-n', '1', merge).trim().split(' ')).toEqual([merge, oldMain, pinned]);
    expect(run(t.main, 'log', '-1', '--format=%B', merge).trim()).toBe('Merge oide/a1 (Agent a1)');
    expect(run(t.main, 'log', '-1', '--format=%an <%ae>|%cn <%ce>', merge).trim()).toBe('t <t@t.invalid>|t <t@t.invalid>');
    // The main checkout followed (a fast-forward): it is on the merge, clean.
    expect(run(t.main, 'rev-parse', 'HEAD').trim()).toBe(merge);
    expect(run(t.main, 'status', '--porcelain')).toBe('');
    await t.dispose();
  });

  it('a board oIDE rewrites in the project folder (.oide/artifacts) does not hold the queue, and stays uncommitted', async () => {
    const t = await setup({ push: true });
    // The repo board, committed, then moved by Autopilot (a changed file) and a new repo artifact (untracked).
    const board = join(t.main, '.oide', 'artifacts', 'backlog');
    mkdirSync(board, { recursive: true });
    writeFileSync(join(board, 'board.json'), '{"cards":[]}\n');
    run(t.main, 'add', '-A');
    run(t.main, 'commit', '-q', '-m', 'board');
    run(t.main, 'push', '-q');
    writeFileSync(join(board, 'board.json'), '{"cards":["moved"]}\n');
    mkdirSync(join(t.main, '.oide', 'artifacts', 'notes'), { recursive: true });
    writeFileSync(join(t.main, '.oide', 'artifacts', 'notes', 'index.md'), 'notes\n');
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['pushed', 'pushed']), WAIT);
    expect(t.merged).toEqual(['a1', 'a2']);
    expect(t.onOrigin('a2.txt')).toBe('a2 work\n');
    // The board's own changes are the person's to commit: never merged, committed or pushed by the queue.
    expect(run(t.main, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).sort()).toEqual([' M .oide/artifacts/backlog/board.json', '?? .oide/artifacts/notes/index.md']);
    expect(t.onOrigin('.oide/artifacts/notes/index.md')).toBeUndefined();
    await t.dispose();
  });

  /** Design rules › "use for the whole project": oIDE writes `designRules` into the main checkout's .oide/config.json. */
  const saveDesignRules = (t: Awaited<ReturnType<typeof setup>>) =>
    saveProjectDesignRules(
      { metaOf: () => ({ kind: 'doc', location: 'repo', projectId: 'p1' }) as never, saveConfig: (path, patch) => t.store.settings.saveProjectConfig(path, patch) },
      t.project,
      { source: 'artifact', artifactId: '350d5333-0000-4000-8000-000000000000' },
    );
  const configJson = (t: Awaited<ReturnType<typeof setup>>) => readFileSync(join(t.main, '.oide', 'config.json'), 'utf8');

  it('settings oIDE saved to .oide/config.json do not hold the queue and stay uncommitted; nor does a person’s edit after that', async () => {
    const t = await setup({ oideConfig: true });
    await saveDesignRules(t);
    expect(run(t.main, 'status', '--porcelain')).toBe(' M .oide/config.json\n');
    const saved = configJson(t);
    expect(saved).toContain('"designRules"');
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged', 'merged']), WAIT);
    expect(t.merged).toEqual(['a1', 'a2']);
    // oIDE's change is still there, uncommitted: never merged over, committed or reset by the queue.
    expect(configJson(t)).toBe(saved);
    expect(run(t.main, 'status', '--porcelain')).toBe(' M .oide/config.json\n');
    expect(run(t.main, 'show', 'HEAD:.oide/config.json')).not.toContain('designRules');

    // A person edits the file by hand: the project folder is not on the landing path, so nothing holds.
    const edited = saved.replace('"version": 1', '"version": 1,\n  "presetId": "cheap"');
    writeFileSync(join(t.main, '.oide', 'config.json'), edited);
    const a3 = join(t.root, 'wt-a3');
    run(t.main, 'worktree', 'add', '-q', '-b', 'oide/a3', a3, 'main');
    writeFileSync(join(a3, 'a3.txt'), 'a3 work\n');
    run(a3, 'add', '-A');
    run(a3, 'commit', '-q', '-m', 'a3 work');
    const fingerprint = (await worktreeFingerprint(a3)).slice(0, 100);
    t.live.set('a3', { id: 'a3', projectId: 'p1', title: 'Agent a3', status: 'ready-for-review', mode: 'auto', model: 'opus', workIn: 'worktree-from-main', branch: 'oide/a3', baseRef: 'main', worktreePath: a3, verification: { state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'off', fingerprint, startedAt: 1, finishedAt: 2 } } as AgentSummary);
    t.landing.poke();
    await vi.waitFor(() => expect(t.merged).toEqual(['a1', 'a2', 'a3']), WAIT);
    expect(configJson(t)).toBe(edited);
    expect(t.landing.status().projects[0]?.holding).toBeUndefined();
    await t.dispose();
  });

  it('a Verified branch that changes .oide/config.json while oIDE’s saved settings are uncommitted is skipped with one warning; the next one lands', async () => {
    const t = await setup({ oideConfig: true });
    // a1 (first in the queue) changes .oide/config.json on its own branch.
    const wt = t.live.get('a1')!.worktreePath!;
    writeFileSync(join(wt, '.oide', 'config.json'), '{\n  "version": 1,\n  "humanPaths": ["infra/**"]\n}\n');
    run(wt, 'add', '-A');
    run(wt, 'commit', '-q', '-m', 'a1 changes config');
    const a = t.live.get('a1')!;
    t.live.set('a1', { ...a, verification: { ...a.verification!, fingerprint: (await worktreeFingerprint(wt)).slice(0, 100) } } as AgentSummary);
    await saveDesignRules(t);
    const saved = configJson(t);
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['blocked_uncommitted', 'merged']), WAIT);
    expect(t.merged).toEqual(['a2']);
    const warnings = t.notices.filter((n) => n.level === 'warning');
    expect(warnings).toEqual([
      { level: 'warning', agentId: 'a1', message: 'Agent a1 changes .oide/config.json, which has settings oIDE saved and nobody committed yet. Commit them, then it lands.' },
    ]);
    // Nothing of a1 was merged, and oIDE's saved settings are untouched.
    expect(existsSync(join(t.main, 'a1.txt'))).toBe(false);
    expect(configJson(t)).toBe(saved);
    expect(run(t.main, 'status', '--porcelain')).toBe(' M .oide/config.json\n');
    // a2 landing moved main, but the blocking file is as it was: a1 is not tried (or warned about) again.
    await t.landing.evaluate();
    expect(t.notices.filter((n) => n.level === 'warning')).toHaveLength(1);
    expect(t.tracked).toEqual(['blocked_uncommitted', 'merged']);

    // The person does what the warning says: a1 is tried again at once. Its branch changes the same lines
    // differently, so it reaches the conflict path (offered to resolve), never stuck in silence.
    run(t.main, 'commit', '-q', '-am', 'settings');
    await t.landing.evaluate();
    await vi.waitFor(() => expect(t.tracked).toEqual(['blocked_uncommitted', 'merged', 'conflicts']), WAIT);
    expect(t.live.get('a1')?.baseConflict?.files).toEqual(['.oide/config.json']);
    expect(t.notices.at(-1)).toMatchObject({ agentId: 'a1', message: expect.stringMatching(/conflicts with Agent a1's branch \(\.oide\/config\.json\)/) });
    await t.dispose();
  });

  it('once the person commits the settings oIDE saved, a branch git refused over them is tried again and lands', async () => {
    const t = await setup({ oideConfig: true });
    await saveDesignRules(t);
    const saved = configJson(t);
    // a1 set the same design rules on its branch: refused while oIDE's copy is uncommitted, clean once committed.
    const wt = t.live.get('a1')!.worktreePath!;
    writeFileSync(join(wt, '.oide', 'config.json'), saved);
    run(wt, 'add', '-A');
    run(wt, 'commit', '-q', '-m', 'a1 sets the design rules');
    const a = t.live.get('a1')!;
    t.live.set('a1', { ...a, verification: { ...a.verification!, fingerprint: (await worktreeFingerprint(wt)).slice(0, 100) } } as AgentSummary);
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['blocked_uncommitted', 'merged']), WAIT);
    expect(t.merged).toEqual(['a2']);
    run(t.main, 'commit', '-q', '-am', 'design rules');
    t.landing.poke();
    await vi.waitFor(() => expect(t.tracked).toEqual(['blocked_uncommitted', 'merged', 'merged']), WAIT);
    expect(t.merged).toEqual(['a2', 'a1']);
    expect(existsSync(join(t.main, 'a1.txt'))).toBe(true);
    expect(run(t.main, 'status', '--porcelain')).toBe('');
    expect(t.notices.filter((n) => n.level === 'warning')).toHaveLength(1);
    await t.dispose();
  });

  it('acceptance: push on, an uncommitted edit to an unrelated file in the project folder: the work lands and is pushed, the checkout fast-forwards and keeps the edit', async () => {
    const t = await setup({ push: true });
    writeFileSync(join(t.main, 'base.txt'), 'base, my edit\n');
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['pushed', 'pushed']), WAIT);
    expect(t.onOrigin('a1.txt')).toBe('a1 work\n');
    expect(t.onOrigin('a2.txt')).toBe('a2 work\n');
    expect(t.checkout).toEqual(['checkout_followed', 'checkout_followed']);
    expect(run(t.main, 'rev-parse', 'HEAD').trim()).toBe(run(t.bare, 'rev-parse', 'main').trim());
    expect(readFileSync(join(t.main, 'base.txt'), 'utf8')).toBe('base, my edit\n');
    expect(run(t.main, 'status', '--porcelain')).toBe(' M base.txt\n');
    expect(t.onOrigin('base.txt')).toBe('base\n');
    expect(t.held).toEqual([]);
    await t.dispose();
  });

  it('acceptance: push on, an uncommitted edit to a file the work changes: it lands and is pushed, the checkout is untouched and the status says it is behind, with no hold', async () => {
    const t = await setup({ push: true, agents: ['a1'] });
    const wt = t.live.get('a1')!.worktreePath!;
    writeFileSync(join(wt, 'base.txt'), 'base, by a1\n');
    run(wt, 'commit', '-q', '-am', 'a1 edits base');
    const a = t.live.get('a1')!;
    t.live.set('a1', { ...a, verification: { ...a.verification!, fingerprint: (await worktreeFingerprint(wt)).slice(0, 100) } } as AgentSummary);
    writeFileSync(join(t.main, 'base.txt'), 'base, my edit\n');
    const head = run(t.main, 'rev-parse', 'HEAD').trim();
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['pushed']), WAIT);
    expect(t.onOrigin('base.txt')).toBe('base, by a1\n');
    expect(t.checkout).toEqual(['checkout_behind']);
    // Exactly as it was: same HEAD, same edit.
    expect(run(t.main, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(readFileSync(join(t.main, 'base.txt'), 'utf8')).toBe('base, my edit\n');
    const p = t.landing.status().projects[0]!;
    expect(p.holding).toBeUndefined();
    expect(p.checkoutBehind).toEqual({ branch: 'main', commits: 3, why: 'local_changes' });
    const note = t.notices.find((n) => /behind/.test(n.message));
    expect(note).toMatchObject({ level: 'info', message: 'main in the project folder is 3 commits behind: your local changes touch files that landed. Pull when ready.' });
    expect(t.held).toEqual([]);
    // The person discards the edit and pulls: the note goes.
    run(t.main, 'checkout', '--', 'base.txt');
    run(t.main, 'merge', '-q', '--ff-only', 'origin/main');
    await vi.waitFor(async () => {
      await t.landing.evaluate();
      expect(t.landing.status().projects[0]?.checkoutBehind).toBeUndefined();
    }, WAIT);
    await t.dispose();
  });

  it('acceptance: push on, the main checkout on another branch: the work lands on origin/main and the checkout is untouched', async () => {
    const t = await setup({ push: true, agents: ['a1'] });
    run(t.main, 'checkout', '-q', '-b', 'feature/x');
    const head = run(t.main, 'rev-parse', 'HEAD').trim();
    const localMain = run(t.main, 'rev-parse', 'main').trim();
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['pushed']), WAIT);
    expect(t.onOrigin('a1.txt')).toBe('a1 work\n');
    expect(run(t.main, 'rev-parse', 'origin/main').trim()).toBe(run(t.bare, 'rev-parse', 'main').trim());
    expect(run(t.main, 'symbolic-ref', '--short', 'HEAD').trim()).toBe('feature/x');
    expect(run(t.main, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(run(t.main, 'rev-parse', 'main').trim()).toBe(localMain);
    expect(t.checkout).toEqual([]);
    await t.dispose();
  });

  it('acceptance: push on, a local commit on main (ahead) is never pushed: landing goes on from the remote tip', async () => {
    const t = await setup({ push: true });
    writeFileSync(join(t.main, 'mine.txt'), 'mine\n');
    run(t.main, 'add', '-A');
    run(t.main, 'commit', '-q', '-m', 'my own commit');
    const head = run(t.main, 'rev-parse', 'HEAD').trim();
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['pushed', 'pushed']), WAIT);
    expect(t.onOrigin('a2.txt')).toBe('a2 work\n');
    expect(t.onOrigin('mine.txt')).toBeUndefined();
    expect(t.originLog()).not.toContain('my own commit');
    expect(run(t.main, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(t.landing.status().projects[0]).toMatchObject({ checkoutBehind: { branch: 'main', why: 'local_commits' } });
    expect(t.landing.status().projects[0]?.holding).toBeUndefined();
    await t.dispose();
  });

  it('acceptance: another clone pushes between the build and the push: rejected as non-fast-forward, nothing lost, no push_refused; main is merged in, checked again, and it lands', async () => {
    let release = '';
    const t = await setup({ push: true, agents: ['a1'], beforeLand: () => (release = pushFromElsewhere(t, false)) });
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['remote_moved', 'pushed']), WAIT);
    expect(t.held).toEqual([]);
    expect(t.onOrigin('release.txt')).toBe('released\n');
    expect(t.onOrigin('a1.txt')).toBe('a1 work\n');
    expect(run(t.bare, 'merge-base', '--is-ancestor', release, 'main')).toBe('');
    // The gate checked a1 again, on a tree with the release in it.
    expect(t.checkedTrees).toEqual([{ agent: 'a1', files: ['a1'] }]);
    expect(run(t.main, 'merge-base', '--is-ancestor', release, 'oide/a1')).toBe('');
    expect(t.notices.filter((n) => n.level === 'warning')).toEqual([]);
    await t.dispose();
  });

  it('a push refused as non-fast-forward whose fetch shows no move (another push URL) is tried again later, never in a loop', async () => {
    const t = await setup({ push: true, agents: ['a1'] });
    // Pushes go to another repository whose main has a commit origin lacks: every push is refused as non-fast-forward,
    // and fetching origin shows nothing new.
    const elsewhere = join(t.root, 'elsewhere.git');
    run(t.root, 'clone', '-q', '--bare', t.bare, elsewhere);
    const other = join(t.root, 'other-push');
    run(t.root, 'clone', '-q', elsewhere, other);
    configure(other);
    writeFileSync(join(other, 'theirs.txt'), 'theirs\n');
    run(other, 'add', '-A');
    run(other, 'commit', '-q', '-m', 'theirs');
    run(other, 'push', '-q', 'origin', 'main');
    run(t.main, 'config', 'remote.origin.pushurl', elsewhere);
    await t.landing.evaluate();
    await t.landing.evaluate();
    await t.landing.evaluate();
    expect(t.logs.filter((l) => l.msg === 'Landing will try again')).toHaveLength(1);
    expect(t.tracked).toEqual([]);
    expect(t.held).toEqual([]);
    expect(t.merged).toEqual([]);
    expect(t.onOrigin('a1.txt')).toBeUndefined();
    await t.dispose();
  });

  it('push on, a main checkout behind origin: the work lands from the remote tip and the checkout fast-forwards past the release', async () => {
    const t = await setup({ push: true });
    const release = pushFromElsewhere(t);
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['pushed', 'pushed']), WAIT);
    expect(t.merged).toEqual(['a1', 'a2']);
    expect(t.checkout).toEqual(['checkout_followed', 'checkout_followed']);
    expect(run(t.main, 'merge-base', '--is-ancestor', release, 'HEAD')).toBe('');
    expect(t.mainLog()).not.toContain("Merge remote-tracking branch 'origin/main'");
    expect(existsSync(join(t.main, 'release.txt'))).toBe(true);
    expect(t.onOrigin('a1.txt')).toBe('a1 work\n');
    expect(t.onOrigin('a2.txt')).toBe('a2 work\n');
    expect(run(t.main, 'status', '--porcelain')).toBe('');
    await t.dispose();
  });

  it('a project without accepted checks holds: "checks pass" would mean nothing', async () => {
    const t = await setup({ hasChecks: false });
    const before = t.mainLog();
    await t.landing.evaluate();
    expect(t.mainLog()).toEqual(before);
    expect(t.merged).toEqual([]);
    expect(t.landing.status().projects[0]).toMatchObject({ holding: 'no_checks', queued: ['a1', 'a2'] });
    await t.dispose();
  });

  it('a push the remote refuses lands nothing, stops the queue for the project, says so once with git’s reason, and suggests Pull request', async () => {
    const t = await setup({ push: true });
    // The remote refuses every push to main, as a protected branch would.
    const hook = join(t.bare, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\necho "main is protected" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const before = t.mainLog();
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['push_failed']), WAIT);
    await t.landing.evaluate();
    await t.landing.evaluate();
    // Nothing landed anywhere: not on origin, not in the project folder; no Revert offered.
    expect(t.merged).toEqual([]);
    expect(t.mainLog()).toEqual(before);
    expect(t.onOrigin('a1.txt')).toBeUndefined();
    expect(t.tracked).toEqual(['push_failed']);
    expect(t.notices).toHaveLength(1);
    expect(t.notices[0]).toMatchObject({ level: 'warning', agentId: 'a1' });
    expect(t.notices[0]!.revert).toBeUndefined();
    expect(t.notices[0]!.message).toMatch(/push to main was refused: .*main is protected/s);
    expect(t.notices[0]!.message).toMatch(/choose Pull request/);
    expect(t.landing.status().projects[0]).toMatchObject({ holding: 'push_refused', queued: ['a1', 'a2'] });
    // The remote accepts pushes again and a person resumes landing: the queue goes on.
    rmSync(hook);
    t.landing.setPaused(true);
    t.landing.setPaused(false);
    await vi.waitFor(() => expect(t.tracked).toEqual(['push_failed', 'pushed', 'pushed']), WAIT);
    expect(t.merged).toEqual(['a1', 'a2']);
    await t.dispose();
  });

  it('main that conflicts with a branch: the merge is aborted, the worktree is as before, and the agent is skipped', async () => {
    const t = await setup({ agents: ['a1', 'a2'] });
    // a2 also writes a1.txt, differently: merging main (with a1) into it conflicts.
    const wt2 = t.live.get('a2')!.worktreePath!;
    writeFileSync(join(wt2, 'a1.txt'), 'a2 says otherwise\n');
    run(wt2, 'add', '-A');
    run(wt2, 'commit', '-q', '-m', 'a2 touches a1.txt');
    const a2 = t.live.get('a2')!;
    t.live.set('a2', { ...a2, verification: { ...a2.verification!, fingerprint: (await worktreeFingerprint(wt2)).slice(0, 100) } } as AgentSummary);
    const head2 = run(wt2, 'rev-parse', 'HEAD');
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged', 'conflicts']), WAIT);
    expect(t.merged).toEqual(['a1']);
    expect(run(wt2, 'rev-parse', 'HEAD')).toBe(head2);
    expect(run(wt2, 'status', '--porcelain').trim()).toBe('');
    expect(t.notices[1]?.message).toMatch(/main conflicts with Agent a2's branch \(a1\.txt\)/);
    // Skipped until its work changes: the next look does not try again.
    await t.landing.evaluate();
    expect(t.tracked).toEqual(['merged', 'conflicts']);
    await t.dispose();
  });

  it('under Autopilot, main that conflicts with a branch goes to the agent once per fingerprint and the queue moves on', async () => {
    const onConflicts = vi.fn(async () => true);
    const t = await setup({ agents: ['a1', 'a2', 'a3'], autopilot: ['a2'], onConflicts });
    await conflictOnA1(t, 'a2');
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged', 'conflicts', 'merged']), WAIT);
    // a2 was sent its conflicts (once); a3 landed after it, the queue did not stop.
    expect(onConflicts).toHaveBeenCalledTimes(1);
    expect(onConflicts).toHaveBeenCalledWith('a2');
    expect(t.merged).toEqual(['a1', 'a3']);
    expect(t.trackedGated).toEqual([undefined, true, undefined]);
    expect(t.notices.find((n) => n.agentId === 'a2')?.message).toBe("main conflicts with Agent a2's branch (a1.txt). Agent a2 is resolving it.");
    // Conflicts with main is set (what keep-current's Ask to resolve sends).
    expect(t.live.get('a2')?.baseConflict).toMatchObject({ target: 'main', files: ['a1.txt'] });
    // The same fingerprint is not tried again.
    await t.landing.evaluate();
    expect(onConflicts).toHaveBeenCalledTimes(1);
    await t.dispose();
  });

  it('conflicts the hook could not send (gate off, rate-limited, ...) keep the person\'s Ask to resolve', async () => {
    const onConflicts = vi.fn(async () => false);
    const t = await setup({ agents: ['a1', 'a2'], keepCurrent: true, onConflicts });
    await conflictOnA1(t, 'a2');
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged', 'conflicts']), WAIT);
    expect(onConflicts).toHaveBeenCalledWith('a2');
    expect(t.trackedGated).toEqual([undefined, false]);
    expect(t.notices[1]?.message).toMatch(/main conflicts with Agent a2's branch \(a1\.txt\).*Ask it to resolve the conflicts from Review\./);
    await t.dispose();
  });

  it('started by a person from a card on an Autopilot board: its work lands on its own, so the conflicts go to the agent', async () => {
    const onConflicts = vi.fn(async () => true);
    const t = await setup({ agents: ['a1', 'a2'], onAutopilotBoard: ['a2'], onConflicts });
    await conflictOnA1(t, 'a2');
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged', 'conflicts']), WAIT);
    expect(onConflicts).toHaveBeenCalledWith('a2');
    expect(t.trackedGated[1]).toBe(true);
    await t.dispose();
  });

  it('neither Autopilot nor Keep branches current: the conflicts are not sent, a person asks', async () => {
    const onConflicts = vi.fn(async () => true);
    const t = await setup({ agents: ['a1', 'a2'], onConflicts });
    await conflictOnA1(t, 'a2');
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged', 'conflicts']), WAIT);
    expect(onConflicts).not.toHaveBeenCalled();
    expect(t.notices[1]?.message).toMatch(/Ask it to resolve the conflicts from Review/);
    await t.dispose();
  });

  it('gate off: nothing is sent to the agent, and the person still gets Ask to resolve', async () => {
    const t = await setup({ agents: ['a1', 'a2'], autopilot: ['a2'], onConflicts: 'gate', gate: false });
    // With the gate off nothing re-verifies; a2 is still Verified from before.
    await conflictOnA1(t, 'a2');
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged', 'conflicts']), WAIT);
    expect(t.sent).toEqual([]);
    expect(t.trackedGated).toEqual([undefined, false]);
    expect(t.notices[1]?.message).toMatch(/Ask it to resolve the conflicts from Review/);
    expect(t.live.get('a2')?.baseConflict).toMatchObject({ target: 'main', files: ['a1.txt'] });
    await t.dispose();
  });

  it('acceptance: the gate sends the conflicts as a round; once the agent resolves and the gate verifies it, the queue merges it with no click', async () => {
    const t = await setup({ agents: ['a1', 'a2'], autopilot: ['a2'], onConflicts: 'gate' });
    const wt2 = await conflictOnA1(t, 'a2');
    t.landing.start();
    await vi.waitFor(() => expect(t.sent.map((s) => s.msg.kind)).toEqual(['merge-conflicts']), WAIT);
    expect(t.merged).toEqual(['a1']);
    expect(t.sent[0]).toEqual({ id: 'a2', msg: expect.objectContaining({ kind: 'merge-conflicts', target: 'main', files: ['a1.txt'], keepCurrent: true }) });
    expect(t.live.get('a2')?.verification).toMatchObject({ state: 'fixing', fixing: 'conflicts', round: 1 });
    expect(t.notices[1]?.message).toBe("main conflicts with Agent a2's branch (a1.txt). Agent a2 is resolving it.");
    // The agent works: merges main in its worktree, resolves, commits and submits.
    t.update('a2', { status: 'running' });
    try {
      run(wt2, 'merge', '--no-edit', 'main');
    } catch {
      // The conflict the agent was told about.
    }
    writeFileSync(join(wt2, 'a1.txt'), 'a1 work\na2 says otherwise\n');
    run(wt2, 'add', '-A');
    run(wt2, 'commit', '-q', '--no-edit');
    expect(t.verification.noteSubmitted('a2')).toBe(true);
    t.update('a2', { status: 'ready-for-review', mergeConflict: undefined, baseConflict: undefined });
    t.verification.noteTurnEnded('a2');
    // The gate verifies the resolved work; the queue lands it on its own.
    await vi.waitFor(() => expect(t.merged).toEqual(['a1', 'a2']), WAIT);
    expect(t.tracked).toEqual(['merged', 'conflicts', 'merged']);
    expect(t.trackedGated).toEqual([undefined, true, undefined]);
    expect(t.mainLog()[0]).toBe('Merge oide/a2 (Agent a2)');
    await t.dispose();
  });

  it('main that brings only what the branch already has: merged into the branch, the tree is unchanged, so it lands with no recheck', async () => {
    const t = await setup({ agents: ['a1'], oideConfig: true });
    const config = '{\n  "version": 1,\n  "humanPaths": ["infra/**"]\n}\n';
    // a1 commits an edit, and main then commits the very same edit: main is new to the branch, its tree is not.
    const wt = t.live.get('a1')!.worktreePath!;
    writeFileSync(join(wt, '.oide', 'config.json'), config);
    run(wt, 'add', '-A');
    run(wt, 'commit', '-q', '-m', 'a1 changes config');
    const fingerprint = (await worktreeFingerprint(wt)).slice(0, 100);
    const a = t.live.get('a1')!;
    t.live.set('a1', { ...a, verification: { ...a.verification!, fingerprint } } as AgentSummary);
    writeFileSync(join(t.main, '.oide', 'config.json'), config);
    run(t.main, 'commit', '-q', '-am', 'same config on main');
    run(t.main, 'push', '-q', 'origin', 'main');
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged']), WAIT);
    expect(t.merged).toEqual(['a1']);
    // Main was merged into the branch first (a merge commit), and the verified tree was the merged tree: no recheck.
    expect(run(t.main, 'log', '--format=%s', 'oide/a1')).toContain('same config on main');
    expect(t.checkedTrees).toEqual([]);
    expect(t.notices.map((n) => n.message)).toEqual(['Merged Agent a1 into main (verified).']);
    expect(existsSync(join(t.main, 'a1.txt'))).toBe(true);
    expect(run(t.main, 'status', '--porcelain')).toBe('');
    await t.dispose();
  });

  it('lands the commit the last check approved: a branch that moves during the check is not landed', async () => {
    const t = await setup({ agents: ['a1'] });
    const wt = t.live.get('a1')!.worktreePath!;
    const before = t.mainLog();
    const target = run(t.main, 'rev-parse', 'main').trim();
    const land = t.git.landCommit('a1', {
      base: 'main',
      push: false,
      target,
      beforeMerge: async () => {
        // A commit lands on the branch while the check runs.
        writeFileSync(join(wt, 'late.txt'), 'not verified\n');
        run(wt, 'add', '-A');
        run(wt, 'commit', '-q', '-m', 'late');
        return true;
      },
    });
    await expect(land).rejects.toBeInstanceOf(LandingChanged);
    expect(t.mainLog()).toEqual(before);
    expect(run(t.main, 'rev-parse', 'main').trim()).toBe(target);
    expect(t.merged).toEqual([]);
    await t.dispose();
  });

  it('acceptance: push off, an overlapping uncommitted edit where main is checked out: that agent is skipped with the warning, the next one lands', async () => {
    const t = await setup();
    const wt = t.live.get('a1')!.worktreePath!;
    writeFileSync(join(wt, 'base.txt'), 'base, by a1\n');
    run(wt, 'commit', '-q', '-am', 'a1 edits base');
    const a = t.live.get('a1')!;
    t.live.set('a1', { ...a, verification: { ...a.verification!, fingerprint: (await worktreeFingerprint(wt)).slice(0, 100) } } as AgentSummary);
    writeFileSync(join(t.main, 'base.txt'), 'base, my edit\n');
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['blocked_uncommitted', 'merged']), WAIT);
    expect(t.merged).toEqual(['a2']);
    expect(t.notices.filter((n) => n.level === 'warning')).toEqual([
      { level: 'warning', agentId: 'a1', message: 'Agent a1 changes base.txt, which has changes in the project folder that nobody committed yet, so oIDE did not merge it. Commit them, then it lands.' },
    ]);
    expect(readFileSync(join(t.main, 'base.txt'), 'utf8')).toBe('base, my edit\n');
    expect(existsSync(join(t.main, 'a2.txt'))).toBe(true);
    expect(existsSync(join(t.main, 'a1.txt'))).toBe(false);
    expect(t.landing.status().projects[0]?.holding).toBeUndefined();
    await t.dispose();
  });

  it('acceptance: a running agent whose files the landed work touched gets the landed notice, with no merge in the project folder', async () => {
    const t = await setup({ push: true, agents: ['a1'], running: [{ id: 'r1', file: 'a1.txt' }] });
    // The project folder does not follow (an untracked a1.txt there): nothing is merged in it.
    writeFileSync(join(t.main, 'a1.txt'), 'scratch\n');
    const head = run(t.main, 'rev-parse', 'HEAD').trim();
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['pushed']), WAIT);
    expect(await t.settleNotices()).toBe(1);
    expect(run(t.main, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(t.landedSent).toEqual([{ id: 'r1', msg: expect.objectContaining({ kind: 'oide-notice', notice: 'landed', base: 'origin/main', files: ['a1.txt'], landed: expect.objectContaining({ title: 'Agent a1' }) }) }]);
    await t.dispose();
  });

  it('Revert this merge adds a revert commit (never a reset) and pushes it when the merge was pushed', async () => {
    const t = await setup({ agents: ['a1'], push: true });
    t.landing.start();
    await vi.waitFor(() => expect(t.notices).toHaveLength(1), WAIT);
    expect(t.merged).toEqual(['a1']);
    const mergeSha = run(t.bare, 'rev-parse', 'main').trim();
    const r = await t.landing.revert(t.notices[0]!.revert!.mergeId);
    expect(r.pushed).toBe(true);
    expect(t.originLog()[0]).toBe('Revert "Merge oide/a1 (Agent a1)"');
    expect(run(t.bare, 'rev-parse', 'main~1').trim()).toBe(mergeSha);
    expect(run(t.bare, 'log', '-1', '--format=%B', 'main').trim()).toBe(`Revert "Merge oide/a1 (Agent a1)"\n\nThis reverts commit ${mergeSha}.\n\nOide-Agent: oIDE local landing`);
    // The project folder followed the revert.
    expect(t.mainLog()[0]).toBe('Revert "Merge oide/a1 (Agent a1)"');
    expect(existsSync(join(t.main, 'a1.txt'))).toBe(false);
    expect(t.onOrigin('a1.txt')).toBeUndefined();
    expect(t.tracked).toEqual(['pushed', 'reverted']);
    await expect(t.landing.revert(t.notices[0]!.revert!.mergeId)).rejects.toThrow(/already reverted/);
    await expect(t.landing.revert('0123456789abcdef')).rejects.toThrow(/no longer knows/);
    await t.dispose();
  });

  it('the revert in the project folder (older git or records) refuses to push a person’s unpushed commits', async () => {
    const t = await setup({ agents: ['a1'], push: true });
    t.landing.start();
    await vi.waitFor(() => expect(t.notices).toHaveLength(1), WAIT);
    const mergeSha = run(t.bare, 'rev-parse', 'main').trim();
    writeFileSync(join(t.main, 'mine.txt'), 'mine\n');
    run(t.main, 'add', '-A');
    run(t.main, 'commit', '-q', '-m', 'my own commit');
    const head = run(t.main, 'rev-parse', 'HEAD').trim();
    // No base: the record predates landing off the project folder, so the revert runs there.
    await expect(t.git.revertLocalMerge('p1', mergeSha, true)).rejects.toThrow(/commits that are not pushed yet/);
    expect(run(t.main, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(t.onOrigin('mine.txt')).toBeUndefined();
    expect(run(t.bare, 'rev-parse', 'main').trim()).toBe(mergeSha);
    await t.dispose();
  });

  it('acceptance: Revert this merge works with the project folder dirty, and is pushed', async () => {
    const t = await setup({ agents: ['a1'], push: true });
    t.landing.start();
    await vi.waitFor(() => expect(t.notices).toHaveLength(1), WAIT);
    writeFileSync(join(t.main, 'base.txt'), 'base, my edit\n');
    writeFileSync(join(t.main, 'scratch.txt'), 'mine\n');
    const r = await t.landing.revert(t.notices[0]!.revert!.mergeId);
    expect(r.pushed).toBe(true);
    expect(t.onOrigin('a1.txt')).toBeUndefined();
    expect(t.originLog()[0]).toBe('Revert "Merge oide/a1 (Agent a1)"');
    // The project folder followed (its edits touch nothing the revert changes) and kept them.
    expect(existsSync(join(t.main, 'a1.txt'))).toBe(false);
    expect(readFileSync(join(t.main, 'base.txt'), 'utf8')).toBe('base, my edit\n');
    expect(run(t.main, 'status', '--porcelain').split('\n').filter(Boolean).sort()).toEqual([' M base.txt', '?? scratch.txt']);
    await t.dispose();
  });

});

describe('baseBranchOf', () => {
  it('names the local branch the work lands on, never a commit', () => {
    expect(baseBranchOf({ baseRef: 'main' })).toBe('main');
    expect(baseBranchOf({ baseRef: 'origin/main' })).toBe('main');
    expect(baseBranchOf({ baseRef: 'refs/heads/dev' })).toBe('dev');
    expect(baseBranchOf({ baseRef: '0123456789abcdef0123456789abcdef01234567' })).toBeUndefined();
    expect(baseBranchOf({})).toBeUndefined();
  });
});

/**
 * The hold's own lines, telemetry and warning, without git: `mainCheck` says what holds, the clock is fake, and
 * no work is ever merged (`verified` never matches, so an open queue just ends the hold).
 */
describe('LocalLandingService holds explain themselves', () => {
  function stub(
    over: { git?: Partial<LocalLandingServiceOptions['git']>; verified?: LocalLandingServiceOptions['verified']; reverify?: LocalLandingServiceOptions['reverify']; push?: boolean } = {},
  ) {
    let now = 1_000_000;
    let check: Awaited<ReturnType<LocalLandingServiceOptions['git']['mainCheck']>> = { ok: false, hold: 'main_dirty', detail: { files: ['.oide/config.json'] } };
    let agents: AgentSummary[] = [
      {
        id: 'a1',
        projectId: 'p1',
        title: 'Agent a1',
        status: 'ready-for-review',
        branch: 'oide/a1',
        baseRef: 'main',
        worktreePath: '/wt/a1',
        verification: { state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'off', fingerprint: 'fp', startedAt: 1, finishedAt: 2 },
      } as AgentSummary,
    ];
    const settings = { agents: { landing: { mode: { p1: 'merge_main' }, localMerge: { p1: { push: over.push ?? false } } } } } as unknown as Settings;
    const logs: Array<{ msg: string; data: Record<string, unknown> }> = [];
    const notices: Array<{ level: string; message: string; showChanges?: { projectId: string } }> = [];
    const held: Array<{ reason?: string; queued?: number }> = [];
    const tracked: LocalLandingOutcome[] = [];
    const landing = new LocalLandingService({
      settings: () => settings,
      kv: { get: () => undefined, set: () => {} },
      project: (id) => (id === 'p1' ? { path: '/p1', trusted: true, name: 'Proj' } : undefined),
      agents: () => agents,
      agent: (id) => agents.find((a) => a.id === id),
      verified: over.verified ?? (async () => undefined),
      needsPerson: async () => false,
      cardClosed: async () => false,
      hasChecks: async () => true,
      git: {
        mainCheck: async () => check,
        branchHas: async () => true,
        filesState: async () => '',
        mergeMainIn: async () => ({ ok: false, conflicts: [], merged: false }),
        land: async () => ({ ok: false, reason: 'moved' }),
        revert: async () => ({ sha: '', pushed: false }),
        ...over.git,
      },
      reverify: over.reverify ?? (async () => false),
      gateActive: () => false,
      isChanged: () => false,
      emit: () => {},
      notify: (n) => void notices.push(n),
      track: (o, extra) => {
        if (o === 'held') held.push({ reason: extra?.reason, queued: extra?.queued });
        else tracked.push(o);
      },
      log: { debug: () => {}, info: (msg: unknown, data: unknown) => void logs.push({ msg: String(msg), data: data as Record<string, unknown> }), warn: () => {} },
      now: () => now,
      tickMs: 0,
    });
    return {
      landing,
      logs,
      notices,
      held,
      tracked,
      advance: (ms: number) => void (now += ms),
      setCheck: (c: typeof check) => void (check = c),
      setAgents: (list: AgentSummary[]) => void (agents = list),
    };
  }

  it('logs one "started" and one "ended" line across five evaluations, and again when the reason changes', async () => {
    const s = stub();
    for (let i = 0; i < 5; i++) {
      await s.landing.evaluate();
      s.advance(60_000);
    }
    expect(s.logs).toEqual([{ msg: 'Landing hold started: main has local changes', data: { project: 'p1', reason: 'main_dirty', files: ['.oide/config.json'], queued: 1 } }]);
    expect(s.landing.status().projects[0]).toMatchObject({ holding: 'main_dirty', holdingSince: 1_000_000, holdingDetail: { files: ['.oide/config.json'] } });
    // A change of reason is said (the same hold goes on, since when it began).
    s.setCheck({ ok: false, hold: 'main_not_base', detail: { branch: 'feature/x' } });
    await s.landing.evaluate();
    await s.landing.evaluate();
    expect(s.logs.slice(1)).toEqual([{ msg: 'Landing hold goes on: the project folder is not on the base branch', data: { project: 'p1', reason: 'main_not_base', branch: 'feature/x', queued: 1, was: 'main_dirty' } }]);
    expect(s.landing.status().projects[0]).toMatchObject({ holding: 'main_not_base', holdingSince: 1_000_000, holdingDetail: { branch: 'feature/x' } });
    // Other files are said too.
    s.setCheck({ ok: false, hold: 'main_dirty', detail: { files: ['a.ts', 'b.ts'] } });
    await s.landing.evaluate();
    expect(s.logs).toHaveLength(3);
    s.setCheck({ ok: true, head: 'h'.repeat(40) });
    for (let i = 0; i < 3; i++) await s.landing.evaluate();
    expect(s.logs.slice(3)).toEqual([{ msg: 'Landing hold ended', data: { project: 'p1', reason: 'main_dirty', after_ms: 300_000 } }]);
    expect(s.landing.status().projects[0]?.holding).toBeUndefined();
    expect(s.landing.status().projects[0]?.holdingSince).toBeUndefined();
    // Counted once per hold, with its reason and how many wait.
    expect(s.held).toEqual([{ reason: 'main_dirty', queued: 1 }]);
  });

  it('warns once after ten minutes with work waiting, and again only for a new hold', async () => {
    const s = stub();
    await s.landing.evaluate();
    s.advance(9 * 60_000);
    await s.landing.evaluate();
    expect(s.notices).toEqual([]);
    s.advance(60_000);
    await s.landing.evaluate();
    expect(s.notices).toEqual([
      {
        level: 'warning',
        message: 'Landing holds in Proj: main has local changes in .oide/config.json. 1 Verified agent waits. Commit, stash or discard them, and the queue goes on.',
        showChanges: { projectId: 'p1' },
      },
    ]);
    for (let i = 0; i < 5; i++) {
      s.advance(10 * 60_000);
      await s.landing.evaluate();
    }
    expect(s.notices).toHaveLength(1);
    // The hold ends, then starts anew: a new hold, told again after its own ten minutes.
    s.setCheck({ ok: true, head: 'h'.repeat(40) });
    await s.landing.evaluate();
    s.setCheck({ ok: false, hold: 'main_dirty', detail: { files: ['.oide/config.json'] } });
    await s.landing.evaluate();
    expect(s.notices).toHaveLength(1);
    s.advance(10 * 60_000);
    await s.landing.evaluate();
    expect(s.notices).toHaveLength(2);
    expect(s.held).toHaveLength(2);
  });

  it('says nothing while Paused, and no warning without work waiting', async () => {
    const s = stub();
    s.landing.setPaused(true);
    await s.landing.evaluate();
    expect(s.logs).toEqual([]);
    expect(s.landing.status().projects[0]).toMatchObject({ holding: 'paused' });
    expect(s.landing.status().projects[0]?.holdingSince).toBeUndefined();
    s.landing.setPaused(false);
    await s.landing.evaluate();
    expect(s.logs).toHaveLength(1);
    // Nothing Verified waits any more: the hold ends (nothing to hold back), and nothing is told.
    s.setAgents([]);
    s.advance(20 * 60_000);
    // Resume poked an evaluation of its own: this one may find it still running, and runs again after it.
    await vi.waitFor(async () => {
      await s.landing.evaluate();
      expect(s.logs.at(-1)?.msg).toBe('Landing hold ended');
    });
    expect(s.notices).toEqual([]);
  });

  it('git failing to look at the target claims no hold (not no_upstream), and keeps a hold already known as it is', async () => {
    const s = stub({ push: true, git: { mainCheck: async () => Promise.reject(new Error('fatal: Unable to create index.lock')) } });
    await s.landing.evaluate();
    expect(s.landing.status().projects[0]?.holding).toBeUndefined();
    expect(s.held).toEqual([]);
    expect(s.logs).toEqual([]);
  });

  // ------------------------------------------------------------ holds oIDE clears on its own (2026-12-09)

  const H1 = '1'.repeat(40);
  const H2 = '2'.repeat(40);
  const M1 = 'a'.repeat(40);

  /** a1 is the verified work (`fp`, the stub's own); the target is at `head`; `land` does what `merge` says. */
  function retryStub(merge: () => Promise<LandResult>) {
    let head = H1;
    const calls = { merge: 0 };
    const s = stub({
      verified: async () => 'fp',
      git: {
        mainCheck: async () => ({ ok: true, head }),
        targetHead: async () => head,
        land: async (_id, o) => {
          calls.merge++;
          if (!(await o.beforeMerge())) throw new Error('changed');
          const r = await merge();
          if (r.ok) s.setAgents([]);
          return r;
        },
      },
    });
    return { ...s, calls, moveMain: (h: string) => void (head = h) };
  }

  it('a merge git refused for a reason that clears (index.lock) is tried again after the backoff, with no change of fingerprint', async () => {
    let fail = true;
    const s = retryStub(async () => {
      if (fail) {
        fail = false;
        throw new Error('fatal: Unable to create .git/index.lock: File exists.');
      }
      return { ok: true, sha: M1, pushed: false };
    });
    await s.landing.evaluate();
    expect(s.calls.merge).toBe(1);
    // Not said (it will be tried again), only logged; nothing tried again at once.
    expect(s.notices).toEqual([]);
    expect(s.logs.map((l) => l.msg)).toContain('Landing will try again');
    await s.landing.evaluate();
    s.advance(10 * 60_000);
    await s.landing.evaluate();
    expect(s.calls.merge).toBe(1);
    s.advance(5 * 60_000);
    await s.landing.evaluate();
    expect(s.calls.merge).toBe(2);
    expect(s.tracked).toEqual(['retried', 'merged']);
    expect(s.notices.map((n) => n.message)).toEqual(['Merged Agent a1 into main (verified).']);
  });

  it('work skipped for a reason that clears is tried again as soon as main’s HEAD moves', async () => {
    let fail = true;
    const s = retryStub(async () => {
      if (fail) {
        fail = false;
        throw new Error('EBUSY: resource busy or locked');
      }
      return { ok: true, sha: M1, pushed: false };
    });
    await s.landing.evaluate();
    await s.landing.evaluate();
    expect(s.calls.merge).toBe(1);
    // A person pulled, or other work landed: main moved.
    s.moveMain(H2);
    await s.landing.evaluate();
    expect(s.calls.merge).toBe(2);
    expect(s.tracked).toEqual(['retried', 'merged']);
  });

  it('after 3 tries it stops and says so once', async () => {
    const s = retryStub(async () => {
      throw new Error('fatal: Unable to create .git/index.lock: File exists.');
    });
    for (let i = 0; i < 6; i++) {
      await s.landing.evaluate();
      s.advance(16 * 60_000);
    }
    s.moveMain(H2);
    await s.landing.evaluate();
    expect(s.calls.merge).toBe(3);
    expect(s.tracked).toEqual(['retried', 'retried', 'failed']);
    expect(s.notices).toEqual([
      {
        level: 'warning',
        agentId: 'a1',
        message: 'oIDE tried 3 times to land Agent a1 and stopped: git could not merge it into main: fatal: Unable to create .git/index.lock: File exists. Merge it from Review.',
      },
    ]);
    // Not in the queue any more.
    expect(s.landing.status().projects[0]?.queued).toEqual([]);
  });

  it('conflicts are not tried again: the agent stays skipped until its work changes', async () => {
    const calls = { mergeMainIn: 0 };
    let head = H1;
    const s = stub({
      verified: async () => 'fp',
      git: {
        mainCheck: async () => ({ ok: true, head }),
        targetHead: async () => head,
        branchHas: async () => false,
        mergeMainIn: async () => {
          calls.mergeMainIn++;
          return { ok: false, conflicts: ['a.ts'], merged: false };
        },
      },
    });
    await s.landing.evaluate();
    s.advance(60 * 60_000);
    head = H2;
    await s.landing.evaluate();
    expect(calls.mergeMainIn).toBe(1);
    expect(s.tracked).toEqual(['conflicts']);
  });

  /**
   * The gate does not start again with main merged in (`reverify` says no while `gate` is false). Main merged into
   * the branch moves its fingerprint off the verified one, as a real merge commit does; `branchHas` is true for
   * the last main merged in.
   */
  function gateStub() {
    let head = H1;
    let mergedIn: string | undefined;
    let gate = false;
    const calls = { mergeMainIn: [] as string[], reverify: 0, merge: 0 };
    const s = stub({
      verified: async () => (mergedIn ? undefined : 'fp'),
      reverify: async () => {
        calls.reverify++;
        return gate;
      },
      git: {
        mainCheck: async () => ({ ok: true, head }),
        targetHead: async () => head,
        branchHas: async (_id, sha) => sha === mergedIn,
        mergeMainIn: async (_id, _base, sha) => {
          calls.mergeMainIn.push(sha);
          mergedIn = sha;
          return { ok: true, conflicts: [], merged: true };
        },
        land: async () => {
          calls.merge++;
          return { ok: false, reason: 'moved' };
        },
      },
    });
    return { ...s, calls, moveMain: (h: string) => void (head = h), gateStarts: () => void (gate = true), status: () => s.landing.status().projects[0] };
  }

  it('a gate that did not start again is asked again once main moves: main as it is now is merged in first', async () => {
    const s = gateStub();
    await s.landing.evaluate();
    expect(s.calls).toEqual({ mergeMainIn: [H1], reverify: 1, merge: 0 });
    expect(s.notices).toEqual([]);
    await s.landing.evaluate();
    expect(s.calls.reverify).toBe(1);
    // Other work landed: main moved, so the branch (with H1 in it) no longer has main. Merged in again, gate asked.
    s.moveMain(H2);
    s.gateStarts();
    await s.landing.evaluate();
    expect(s.calls).toEqual({ mergeMainIn: [H1, H2], reverify: 2, merge: 0 });
    expect(s.tracked).toEqual(['retried']);
    expect(s.status()?.current).toEqual({ agentId: 'a1', step: 'checking' });
    // Never merged into main on a tree the gate has not seen.
    expect(s.calls.merge).toBe(0);
  });

  it('a gate that never starts again is tried 3 times (main moving or not), then said once', async () => {
    const s = gateStub();
    await s.landing.evaluate();
    // Main moves: the second try merges it in and asks the gate.
    s.moveMain(H2);
    await s.landing.evaluate();
    expect(s.calls).toEqual({ mergeMainIn: [H1, H2], reverify: 2, merge: 0 });
    // The backoff: main as it was, already in the branch, so only the gate is asked.
    s.advance(16 * 60_000);
    await s.landing.evaluate();
    expect(s.calls).toEqual({ mergeMainIn: [H1, H2], reverify: 3, merge: 0 });
    expect(s.tracked).toEqual(['retried', 'retried', 'failed']);
    expect(s.notices).toEqual([
      { level: 'warning', agentId: 'a1', message: 'oIDE tried 3 times to land Agent a1 and stopped: its checks did not start again with main merged in. Merge it from Review.' },
    ]);
    // Stopped: neither time nor main moving tries it again.
    s.advance(60 * 60_000);
    s.moveMain('3'.repeat(40));
    await s.landing.evaluate();
    expect(s.calls).toEqual({ mergeMainIn: [H1, H2], reverify: 3, merge: 0 });
    expect(s.notices).toHaveLength(1);
  });
});
