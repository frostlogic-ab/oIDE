import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onlyBaseMergedIn, worktreeFingerprint } from '@oide/git';
import type { AgentSummary, AgentVerification, MergeConflictsMessage, Settings, UserMessage } from '@oide/protocol';
import { GitService } from './git.js';
import { cleanUp, setup, WAIT } from './local-landing-testkit.js';
import { REVIEW_KEPT_NOTE, VerificationService } from './verification.js';

/**
 * Keep waiting branches current with main (ADR 0038 amendment 2026-12-02), on real repositories: an
 * origin, the project's main checkout and agent worktrees, with GitService's keep-current round and (for
 * the acceptance scenario) the verification gate's re-verify on its own.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch {
      // Windows under load (wiki testing.md, "Load and flakes"): a git that just ran in the folder may
      // hold it a moment after it exited (EPERM on the folder itself). A temp folder left behind fails
      // nothing; the OS clears it.
    }
  }
});

const run = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const PR = { number: 7, url: 'https://github.com/o/r/pull/7', state: 'open' as const, checkedAt: 1 };

function repo(opts: { keepCurrent?: boolean; trusted?: boolean; openPr?: 'never' | 'verified' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'oide-keep-current-'));
  dirs.push(root);
  const bare = join(root, 'origin.git');
  const main = join(root, 'main');
  run(root, 'init', '-q', '--bare', '-b', 'main', bare);
  run(root, 'init', '-q', '-b', 'main', main);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@t.invalid'], ['commit.gpgsign', 'false']]) run(main, 'config', k!, v!);
  writeFileSync(join(main, 'shared.txt'), 'line 1\nline 2\n');
  run(main, 'add', '-A');
  run(main, 'commit', '-q', '-m', 'base');
  run(main, 'remote', 'add', 'origin', bare);
  run(main, 'push', '-q', '-u', 'origin', 'main');

  const agents = new Map<string, AgentSummary>();
  const sent: Array<{ id: string; msg: UserMessage }> = [];
  const tracked: Array<[string, unknown]> = [];
  const notes: Array<{ level: string; message: string }> = [];
  const kv = new Map<string, unknown>();
  const landing = { mode: opts.openPr === 'verified' ? { p1: 'pull_request' } : {}, autoMerge: {}, keepCurrent: opts.keepCurrent ?? true };
  const verification = { checks: true, reviewer: false, maxRounds: 3, reviewerCli: 'other' };
  const settings = { agents: { fetchIntervalMinutes: 10, cleanup: 'never', autoFixPrs: { conflicts: false, ci: false }, landing, verification } } as unknown as Settings;
  const project = { id: 'p1', name: 'P', path: main, trusted: opts.trusted ?? true };
  const update = (id: string, patch: Partial<AgentSummary>) => {
    const a = agents.get(id);
    if (!a) return;
    const next = { ...a, ...patch } as AgentSummary;
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete (next as Record<string, unknown>)[k];
    agents.set(id, next);
    onSummary(next);
  };
  let onSummary: (a: AgentSummary) => void = () => {};
  const svc = new GitService({
    ctx: {
      log: { debug: () => {}, warn: () => {}, error: () => {} },
      emit: (e: string, p: { level: string; message: string }) => (e === 'notify' && notes.push(p), true),
      telemetry: { service: { track: (n: string, p: unknown) => void tracked.push([n, p]) } },
    } as never,
    store: {
      ui: { kv: { get: (k: string) => kv.get(k), set: (k: string, v: unknown) => void kv.set(k, v), delete: (k: string) => void kv.delete(k), keys: () => [...kv.keys()] } },
      agents: { archivedWorktrees: () => [] },
    } as never,
    settings: { get: () => settings, onChange: () => () => {} } as never,
    worktrees: {} as never,
    projects: { get: () => project, require: () => project, list: () => [project] } as never,
    agents: {
      list: () => [...agents.values()],
      get: (id) => agents.get(id),
      setDiff: () => {},
      setPr: (id, pr) => update(id, { pr }),
      setMergeConflict: (id, m) => update(id, { mergeConflict: m }),
      setBaseConflict: (id, c) => update(id, { baseConflict: c }),
      setKeptBoth: (id, k) => update(id, { keptBoth: k }),
      send: async (id, msg) => void sent.push({ id, msg }),
    },
    archiveMerged: async (id) => void agents.delete(id),
    removeWorktreeOf: async () => false,
    gh: { available: async () => true, prLookup: async () => ({}), prView: async () => undefined } as never,
  });

  /** An agent on `oide/<id>` with one commit of its own, idle and waiting for review. */
  const agent = (id: string, file: string, content: string, patch: Partial<AgentSummary> = {}) => {
    const wt = join(root, id);
    run(main, 'worktree', 'add', '-q', '-b', `oide/${id}`, wt, 'main');
    writeFileSync(join(wt, file), content);
    run(wt, 'add', '-A');
    run(wt, 'commit', '-q', '-m', `${id} work`);
    const a = { id, projectId: 'p1', title: `Agent ${id}`, status: 'ready-for-review', branch: `oide/${id}`, baseRef: 'main', worktreePath: wt, workIn: 'worktree-from-main', ...patch } as AgentSummary;
    agents.set(id, a);
    return wt;
  };
  /** A commit on main in the main checkout (another agent's work landed). */
  const landOnMain = (file: string, content: string, push = false) => {
    writeFileSync(join(main, file), content);
    run(main, 'add', '-A');
    run(main, 'commit', '-q', '-m', `land ${file}`);
    if (push) run(main, 'push', '-q', 'origin', 'main');
    return run(main, 'rev-parse', 'HEAD');
  };
  const parents = (wt: string) => run(wt, 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1);
  return {
    svc,
    root,
    main,
    bare,
    agents,
    sent,
    tracked,
    notes,
    landing,
    verification,
    settings,
    project,
    agent,
    landOnMain,
    parents,
    update,
    onSummary: (fn: (a: AgentSummary) => void) => void (onSummary = fn),
  };
}

// Genuinely slow (wiki testing.md, "Load and flakes"): each test builds an origin, a main checkout and
// agent worktrees, and the PR test pushes and fetches to a local remote (git-receive-pack through MSYS
// sh.exe on Windows); 3-8 s on an idle machine and 3-4 times that while other agents share it.
describe('GitService keep branches current (ADR 0038)', { timeout: 60_000 }, () => {
  it('off by default: a branch behind main is not touched', async () => {
    const t = repo({ keepCurrent: false });
    const wt = t.agent('a1', 'a.txt', 'a\n');
    const head = run(wt, 'rev-parse', 'HEAD');
    t.landOnMain('m.txt', 'm\n');
    expect(await t.svc.keepBranchCurrent('a1')).toBe('skipped');
    await t.svc.keepCurrent();
    expect(run(wt, 'rev-parse', 'HEAD')).toBe(head);
    await t.svc.dispose();
  });

  it('a branch behind main merges it in (a merge commit, never a rebase), says so to re-verify, and is current afterwards', async () => {
    const t = repo();
    const kept = vi.fn();
    t.svc.onKeptCurrent = kept;
    const wt = t.agent('a1', 'a.txt', 'a\n');
    const before = run(wt, 'rev-parse', 'HEAD');
    const mainSha = t.landOnMain('m.txt', 'm\n');
    expect(await t.svc.keepBranchCurrent('a1')).toBe('merged');
    expect(t.parents(wt)).toEqual([before, mainSha]);
    expect(run(wt, 'log', '-1', '--format=%B')).toContain('Merge main into oide/a1');
    expect(run(wt, 'log', '-1', '--format=%B')).toContain('Oide-Agent: Agent a1');
    expect(run(wt, 'status', '--porcelain')).toBe('');
    expect(kept).toHaveBeenCalledWith('a1');
    expect(t.tracked).toEqual([['branch_kept_current', { outcome: 'merged', pr: false, gated: false }]]);
    expect(await t.svc.keepBranchCurrent('a1')).toBe('current');
    await t.svc.dispose();
  });

  it('a conflicting branch is not touched: "Conflicts with main", offered (or gated) once, and Ask to resolve sends it', async () => {
    const t = repo();
    const onConflict = vi.fn(async () => false);
    t.svc.onBaseConflict = onConflict;
    const wt = t.agent('a1', 'shared.txt', 'agent line\nline 2\n');
    const head = run(wt, 'rev-parse', 'HEAD');
    const mainSha = t.landOnMain('shared.txt', 'main line\nline 2\n');
    expect(await t.svc.keepBranchCurrent('a1')).toBe('conflicts');
    expect(run(wt, 'rev-parse', 'HEAD')).toBe(head);
    expect(run(wt, 'status', '--porcelain')).toBe('');
    expect(t.agents.get('a1')?.baseConflict).toMatchObject({ target: 'main', targetSha: mainSha, files: ['shared.txt'] });
    expect(onConflict).toHaveBeenCalledTimes(1);
    // A changed line is not add/add: oIDE kept nothing, and it is counted once.
    expect(t.tracked).toEqual([
      ['merge_conflict_auto', { outcome: 'needs_agent', hunks: '1' }],
      ['branch_kept_current', { outcome: 'conflicts', pr: false, gated: false }],
    ]);
    expect(t.agents.get('a1')?.keptBoth).toBeUndefined();
    // The next round sees the same conflict: nothing new is offered or counted.
    expect(await t.svc.keepBranchCurrent('a1')).toBe('conflicts');
    expect(onConflict).toHaveBeenCalledTimes(1);
    expect(t.tracked).toHaveLength(2);

    const r = await t.svc.askToResolve('a1', 'keep-current');
    expect(r.files).toBe(1);
    const msg = t.sent[0]!.msg as MergeConflictsMessage;
    expect(msg).toMatchObject({ kind: 'merge-conflicts', target: 'main', targetSha: mainSha, mergeRef: 'main', files: ['shared.txt'], keepCurrent: true });
    expect(t.agents.get('a1')?.baseConflict).toBeUndefined();
    expect(t.agents.get('a1')?.mergeConflict).toMatchObject({ target: 'main', files: ['shared.txt'] });
    // Resolving: the agent is no longer waiting, so the round leaves it alone.
    expect(await t.svc.keepBranchCurrent('a1')).toBe('skipped');
    await t.svc.dispose();
  });

  it('"Resolving merge conflicts" left by a turn that ended without a submit (or before a restart) does not hold the round back for good', async () => {
    const t = repo();
    // As AgentsService does: summaries with conflicts oIDE sent reach GitService.noteSummary.
    t.onSummary((a) => void (a.mergeConflict && t.svc.noteSummary(a)));
    const onConflict = vi.fn(async () => false);
    t.svc.onBaseConflict = onConflict;
    t.agent('a1', 'shared.txt', 'agent line\nline 2\n');
    const mainSha = t.landOnMain('shared.txt', 'main line\nline 2\n');
    expect(await t.svc.keepBranchCurrent('a1')).toBe('conflicts');
    await t.svc.askToResolve('a1', 'keep-current');
    expect(await t.svc.keepBranchCurrent('a1')).toBe('skipped');
    // The agent works on them, then ends its turn without resolving or submitting.
    t.update('a1', { status: 'running' });
    expect(t.agents.get('a1')?.mergeConflict).toBeDefined();
    t.update('a1', { status: 'done' });
    expect(t.agents.get('a1')?.mergeConflict).toBeUndefined();
    // "Conflicts with main" again for the same commit (a person can Ask to resolve), and the rounds that follow
    // do not send the same conflicts again: no loop of agent turns while main stays where it is.
    expect(t.agents.get('a1')?.baseConflict).toMatchObject({ target: 'main', targetSha: mainSha, files: ['shared.txt'] });
    expect(await t.svc.keepBranchCurrent('a1')).toBe('conflicts');
    expect(await t.svc.keepBranchCurrent('a1')).toBe('conflicts');
    expect(onConflict).toHaveBeenCalledTimes(1);
    // Main moved: a new conflict, sent once.
    const moved = t.landOnMain('shared.txt', 'main line again\nline 2\n');
    expect(await t.svc.keepBranchCurrent('a1')).toBe('conflicts');
    expect(t.agents.get('a1')?.baseConflict?.targetSha).toBe(moved);
    expect(onConflict).toHaveBeenCalledTimes(2);

    // After a restart nobody saw the turn: a mark older than 6 hours is dropped by the round itself.
    t.update('a1', { baseConflict: undefined, mergeConflict: { target: 'main', targetSha: moved, files: ['shared.txt'], sentAt: Date.now() - 7 * 60 * 60_000 } });
    t.onSummary(() => {});
    expect(await t.svc.keepBranchCurrent('a1')).toBe('conflicts');
    expect(t.agents.get('a1')?.mergeConflict).toBeUndefined();
    expect(onConflict).toHaveBeenCalledTimes(3);
    await t.svc.dispose();
  });

  it('both sides only added a row at the end of the same table: kept both with no agent turn, Review is told, the gate looks again', async () => {
    const t = repo();
    const onConflict = vi.fn(async () => true);
    const kept = vi.fn();
    t.svc.onBaseConflict = onConflict;
    t.svc.onKeptCurrent = kept;
    const wt = t.agent('a1', 'shared.txt', 'line 1\nline 2\nrow from the agent\n');
    const head = run(wt, 'rev-parse', 'HEAD');
    const mainSha = t.landOnMain('shared.txt', 'line 1\nline 2\nrow from main\n');
    expect(await t.svc.keepBranchCurrent('a1')).toBe('merged');
    // main's row first, then the branch's; a real merge commit with the trailer; nothing sent to the agent.
    expect(readFileSync(join(wt, 'shared.txt'), 'utf8')).toBe('line 1\nline 2\nrow from main\nrow from the agent\n');
    expect(t.parents(wt)).toEqual([head, mainSha]);
    expect(run(wt, 'log', '-1', '--format=%B')).toContain('Oide-Agent: Agent a1');
    expect(run(wt, 'status', '--porcelain')).toBe('');
    expect(t.sent).toEqual([]);
    expect(onConflict).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalledWith('a1');
    const a = t.agents.get('a1')!;
    expect(a.baseConflict).toBeUndefined();
    expect(a.keptBoth).toMatchObject({ target: 'main', targetSha: mainSha, sha: run(wt, 'rev-parse', 'HEAD'), files: [{ path: 'shared.txt', hunks: 1, shown: [{ base: ['row from main'], branch: ['row from the agent'] }] }] });
    expect(t.tracked).toEqual([['merge_conflict_auto', { outcome: 'resolved', hunks: '1' }]]);
    expect(await t.svc.keepBranchCurrent('a1')).toBe('current');
    await t.svc.dispose();
  });

  it('with Resolve conflicts where both sides only added lines off for the project, the same conflict goes to Ask to resolve', async () => {
    const t = repo();
    (t.landing as Record<string, unknown>).keepBoth = { p1: false };
    const wt = t.agent('a1', 'shared.txt', 'line 1\nline 2\nrow from the agent\n');
    const head = run(wt, 'rev-parse', 'HEAD');
    t.landOnMain('shared.txt', 'line 1\nline 2\nrow from main\n');
    expect(await t.svc.keepBranchCurrent('a1')).toBe('conflicts');
    expect(run(wt, 'rev-parse', 'HEAD')).toBe(head);
    expect(t.agents.get('a1')?.baseConflict).toMatchObject({ files: ['shared.txt'] });
    expect(t.tracked).toEqual([['branch_kept_current', { outcome: 'conflicts', pr: false, gated: false }]]);
    await t.svc.dispose();
  });

  it('acceptance: two agents add a row to the same table; after one is merged the other is kept current with no agent turn, and a failing check goes back to it as a normal round', async () => {
    const t = repo();
    const wt1 = t.agent('a1', 'shared.txt', 'line 1\nline 2\nrow one\n');
    const wt2 = t.agent('a2', 'shared.txt', 'line 1\nline 2\nrow two\n');
    const verifiedOn = async (wt: string): Promise<AgentVerification> => ({
      state: 'verified',
      round: 0,
      maxRounds: 3,
      checks: 'passed',
      reviewer: 'off',
      startedAt: 1,
      finishedAt: 2,
      fingerprint: (await worktreeFingerprint(wt)).slice(0, 100),
    });
    t.update('a1', { verification: await verifiedOn(wt1) });
    t.update('a2', { verification: await verifiedOn(wt2) });
    const gitWork = new Set<Promise<unknown>>();
    const tracked = <T,>(p: Promise<T>): Promise<T> => {
      gitWork.add(p);
      const done = () => void gitWork.delete(p);
      p.then(done, done);
      return p;
    };
    const sentToAgent: Array<{ id: string; msg: UserMessage }> = [];
    const checksRun = vi.fn(async (id: string) => {
      t.update(id, { checksRun: { state: 'done', trigger: 'submit', startedAt: 3, finishedAt: 4, checks: [{ id: 'test', name: 'pnpm test', status: 'failed', exitCode: 1 }] } });
    });
    const verification = new VerificationService({
      settings: { get: () => t.settings },
      agents: {
        get: (id) => t.agents.get(id),
        spec: () => undefined,
        list: () => [...t.agents.values()],
        send: async (id, msg) => void sentToAgent.push({ id, msg }),
        setVerification: (id, v) => t.update(id, { verification: v }),
      },
      projects: { get: () => t.project },
      checks: { planned: async () => ({ run: true }), run: checksRun, idle: async () => {}, cancel: () => true, output: async () => ({ text: 'expected 2 rows' }) },
      reviewer: { whyNot: () => undefined, start: async () => ({}), cancel: async () => {}, onEnded: () => () => {} },
      sendFeedback: () => true,
      fingerprint: async (id) => {
        const wt = t.agents.get(id)?.worktreePath;
        return wt ? tracked(worktreeFingerprint(wt)) : undefined;
      },
      mergedMainOnly: async (id, from, now) => {
        const wt = t.agents.get(id)?.worktreePath;
        return wt ? tracked(onlyBaseMergedIn(wt, { fromTree: from, currentTree: now, base: 'main' })) : false;
      },
      reverifyDelayMs: 0,
      notifyReady: () => {},
    });
    t.onSummary((a) => verification.noteSummary(a));
    t.svc.onKeptCurrent = (id) => verification.noteWorkChanged(id);
    const onConflict = vi.fn(async () => false);
    t.svc.onBaseConflict = onConflict;

    expect((await t.svc.mergeLocal('a1')).ok).toBe(true);
    await t.svc.keepCurrent();
    expect(readFileSync(join(wt2, 'shared.txt'), 'utf8')).toBe('line 1\nline 2\nrow one\nrow two\n');
    expect(onConflict).not.toHaveBeenCalled();
    expect(t.sent).toEqual([]);

    // The gate runs the checks in full on the merged tree; the failure is a normal round for the builder.
    await vi.waitFor(() => expect(sentToAgent).toHaveLength(1), { timeout: 10_000, interval: 20 });
    expect(checksRun).toHaveBeenCalledTimes(1);
    expect(sentToAgent[0]).toMatchObject({ id: 'a2', msg: { kind: 'check-failure', round: 1, maxRounds: 3 } });
    expect(t.agents.get('a2')?.verification).toMatchObject({ state: 'fixing', round: 1 });
    verification.dispose();
    await t.svc.dispose();
    while (gitWork.size) await Promise.allSettled([...gitWork]);
  });

  it('never while the agent works or is paused, never with uncommitted work, never in an untrusted project', async () => {
    // One repository, one agent behind main; each case changes only what it is about.
    const t = repo();
    const wt = t.agent('a1', 'a.txt', 'a\n');
    const head = run(wt, 'rev-parse', 'HEAD');
    t.landOnMain('m.txt', 'm\n');
    for (const status of ['running', 'queued', 'paused', 'needs-permission', 'has-question', 'stopped'] as const) {
      t.update('a1', { status });
      expect(await t.svc.keepBranchCurrent('a1'), status).toBe('skipped');
    }
    t.update('a1', { status: 'ready-for-review', verification: { state: 'checking', round: 0, maxRounds: 3, checks: 'running', reviewer: 'off', startedAt: 1 } });
    expect(await t.svc.keepBranchCurrent('a1')).toBe('skipped');
    t.update('a1', { verification: undefined });
    t.project.trusted = false;
    expect(await t.svc.keepBranchCurrent('a1')).toBe('skipped');
    t.project.trusted = true;
    writeFileSync(join(wt, 'a.txt'), 'half-done\n');
    expect(await t.svc.keepBranchCurrent('a1')).toBe('skipped');
    expect(run(wt, 'rev-parse', 'HEAD')).toBe(head);
    // The same agent, idle and clean again: now it is kept current.
    run(wt, 'checkout', '--', 'a.txt');
    expect(await t.svc.keepBranchCurrent('a1')).toBe('merged');
    await t.svc.dispose();
  });

  it('a PR branch merges origin/main (what the PR lands on), and is pushed only once Verified again', async () => {
    const t = repo();
    const wt = t.agent('a1', 'a.txt', 'a\n', { pr: PR });
    run(wt, 'push', '-q', '-u', 'origin', 'oide/a1');
    const pushed = run(t.bare, 'rev-parse', 'oide/a1');
    const originMain = t.landOnMain('m.txt', 'm\n', true);
    // A local-only commit on main that the PR does not land on.
    t.landOnMain('local.txt', 'local\n');
    run(t.main, 'fetch', '-q', 'origin');
    expect(await t.svc.keepBranchCurrent('a1')).toBe('merged');
    expect(t.parents(wt)[1]).toBe(originMain);
    expect(run(wt, 'log', '-1', '--format=%s')).toBe('Merge origin/main into oide/a1');
    expect(t.tracked).toEqual([['branch_kept_current', { outcome: 'merged', pr: true, gated: false }]]);

    const verifiedOn: { fp?: string } = {};
    t.svc.landing = { verified: async () => verifiedOn.fp, needsPerson: async () => false };
    // Not Verified (again) yet: nothing is pushed.
    expect(await t.svc.pushKeptCurrent('a1')).toBe('skipped');
    expect(run(t.bare, 'rev-parse', 'oide/a1')).toBe(pushed);
    verifiedOn.fp = 'fp-2';
    t.update('a1', { verification: { state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'off', startedAt: 1, finishedAt: 2, fingerprint: 'fp-2' } });
    expect(await t.svc.pushKeptCurrent('a1')).toBe('pushed');
    expect(run(t.bare, 'rev-parse', 'oide/a1')).toBe(run(wt, 'rev-parse', 'HEAD'));
    // Once only.
    expect(await t.svc.pushKeptCurrent('a1')).toBe('skipped');
    await t.svc.dispose();
  });

  it('acceptance: two Verified agents, one is merged; the other gets main merged in, is re-verified and stays Verified with no click', async () => {
    const t = repo();
    t.verification.reviewer = true;
    const wt1 = t.agent('a1', 'one.txt', 'one\n');
    const wt2 = t.agent('a2', 'two.txt', 'two\n');
    const verifiedOn = async (wt: string): Promise<AgentVerification> => ({
      state: 'verified',
      round: 0,
      maxRounds: 3,
      checks: 'passed',
      reviewer: 'pass',
      startedAt: 1,
      finishedAt: 2,
      fingerprint: (await worktreeFingerprint(wt)).slice(0, 100),
    });
    t.update('a1', { verification: await verifiedOn(wt1) });
    t.update('a2', { verification: await verifiedOn(wt2) });
    const reviewerStart = vi.fn(async () => ({}));
    // The gate's own git work (fingerprints, the merge check) runs in the background: waited for before
    // the folders are removed, or a git still running in them locks them on Windows.
    const gitWork = new Set<Promise<unknown>>();
    const tracked = <T,>(p: Promise<T>): Promise<T> => {
      gitWork.add(p);
      const done = () => void gitWork.delete(p);
      p.then(done, done);
      return p;
    };
    const checksRun = vi.fn(async (id: string) => {
      t.update(id, { checksRun: { state: 'done', trigger: 'submit', startedAt: 3, finishedAt: 4, checks: [{ id: 'test', name: 'pnpm test', status: 'passed', exitCode: 0 }] } });
    });
    const verification = new VerificationService({
      settings: { get: () => t.settings },
      agents: {
        get: (id) => t.agents.get(id),
        spec: () => undefined,
        list: () => [...t.agents.values()],
        send: async () => {},
        setVerification: (id, v) => t.update(id, { verification: v }),
      },
      projects: { get: () => t.project },
      checks: { planned: async () => ({ run: true }), run: checksRun, idle: async () => {}, cancel: () => true, output: async () => ({ text: '' }) },
      reviewer: { whyNot: () => undefined, start: reviewerStart, cancel: async () => {}, onEnded: () => () => {} },
      sendFeedback: () => true,
      fingerprint: async (id) => {
        const wt = t.agents.get(id)?.worktreePath;
        return wt ? tracked(worktreeFingerprint(wt)) : undefined;
      },
      mergedMainOnly: async (id, from, now) => {
        const wt = t.agents.get(id)?.worktreePath;
        return wt ? tracked(onlyBaseMergedIn(wt, { fromTree: from, currentTree: now, base: 'main' })) : false;
      },
      reverifyDelayMs: 0,
      notifyReady: () => {},
      onVerified: (id) => void t.svc.pushKeptCurrent(id),
    });
    t.onSummary((a) => verification.noteSummary(a));
    t.svc.onKeptCurrent = (id) => verification.noteWorkChanged(id);
    t.svc.onBaseConflict = (id) => verification.conflictRound(id, () => t.svc.askToResolve(id, 'keep-current'));
    const before = t.agents.get('a2')!.verification!;

    // The person merges a1 (Review › Merge): main moves, a1 is archived, and the round runs on its own.
    expect((await t.svc.mergeLocal('a1')).ok).toBe(true);
    expect(t.agents.has('a1')).toBe(false);
    await t.svc.keepCurrent();
    const main = run(t.main, 'rev-parse', 'HEAD');
    expect(t.parents(wt2)[1]).toBe(main);

    await vi.waitFor(
      () => {
        const v = t.agents.get('a2')?.verification;
        expect(v?.state === 'verified' && v.fingerprint !== before.fingerprint).toBe(true);
      },
      { timeout: 10_000, interval: 20 },
    );
    const after = t.agents.get('a2')!.verification!;
    expect(after).toMatchObject({ state: 'verified', checks: 'passed', reviewer: 'pass', reason: REVIEW_KEPT_NOTE });
    expect(after.fingerprint).toBe((await worktreeFingerprint(wt2)).slice(0, 100));
    expect(checksRun).toHaveBeenCalledTimes(1);
    // Only main came in: the reviewer's pass holds, no new review.
    expect(reviewerStart).not.toHaveBeenCalled();
    verification.dispose();
    await t.svc.dispose();
    while (gitWork.size) await Promise.allSettled([...gitWork]);
  });
});

/** A gate that failed for reasons not of the branch's making (every round answered with no change). */
const FAILED_NOT_OURS: AgentVerification = {
  state: 'failed',
  round: 3,
  maxRounds: 3,
  checks: 'failed',
  reviewer: 'off',
  reason: 'The checks still fail after 3 rounds of fixes.',
  mainRetry: { cause: 'no-change', checks: ['test'] },
  startedAt: 1,
  finishedAt: 2,
};

describe('GitService: gate failed work comes back when main moves', { timeout: 60_000 }, () => {
  /** A fake gate: wants every head it has not been told about, and records what it was asked. */
  function fakeGate() {
    const tried: string[] = [];
    const started: string[] = [];
    return {
      tried,
      started,
      gate: {
        wants: (_id: string, sha: string) => !tried.includes(sha) && !started.includes(sha),
        start: (_id: string, sha: string) => (started.push(sha), true),
        tried: (_id: string, sha: string) => void tried.push(sha),
      },
    };
  }

  /** The real verification gate over the repo, wired to GitService as core does; main is fixed (checks pass). */
  function realGate(t: ReturnType<typeof repo>) {
    const gitWork = new Set<Promise<unknown>>();
    const tracked = <T,>(p: Promise<T>): Promise<T> => {
      gitWork.add(p);
      const done = () => void gitWork.delete(p);
      p.then(done, done);
      return p;
    };
    const checksRun = vi.fn(async (id: string) => {
      t.update(id, { checksRun: { state: 'done', trigger: 'submit', startedAt: 3, finishedAt: 4, checks: [{ id: 'test', name: 'pnpm test', status: 'passed', exitCode: 0 }] } });
    });
    const comments: string[] = [];
    const notifyReady = vi.fn();
    let limited = false;
    const verification = new VerificationService({
      settings: { get: () => t.settings },
      agents: {
        get: (id) => t.agents.get(id),
        spec: () => undefined,
        list: () => [...t.agents.values()],
        send: async () => {},
        setVerification: (id, v) => t.update(id, { verification: v }),
      },
      projects: { get: () => t.project },
      checks: { planned: async () => ({ run: true }), run: checksRun, idle: async () => {}, cancel: () => true, output: async () => ({ text: '' }) },
      reviewer: { whyNot: () => undefined, start: async () => ({}), cancel: async () => {}, onEnded: () => () => {} },
      sendFeedback: () => true,
      fingerprint: async (id) => {
        const w = t.agents.get(id)?.worktreePath;
        return w ? tracked(worktreeFingerprint(w)) : undefined;
      },
      accountLimited: () => limited,
      notifyReady,
      onMainRetry: (_id, sha) => void comments.push(`Main moved (${sha.slice(0, 7)}): checking again`),
    });
    t.onSummary((a) => verification.noteSummary(a));
    t.svc.onKeptCurrent = (id) => verification.noteWorkChanged(id);
    t.svc.gateRetry = {
      wants: (id, sha) => verification.wantsMainRetry(id, sha),
      start: (id, sha) => verification.retryOnMainMoved(id, sha),
      tried: (id, sha) => verification.noteMainTried(id, sha),
    };
    return {
      verification,
      checksRun,
      comments,
      notifyReady,
      setLimited: (l: boolean) => void (limited = l),
      close: async () => {
        verification.dispose();
        await t.svc.dispose();
        while (gitWork.size) await Promise.allSettled([...gitWork]);
      },
    };
  }

  it('acceptance: a Gate failed agent whose failures were main\'s is merged up and Verified on its own, with Keep branches current off; once per head', async () => {
    const t = repo({ keepCurrent: false });
    const wt = t.agent('a1', 'a.txt', 'a\n', { verification: FAILED_NOT_OURS });
    const before = run(wt, 'rev-parse', 'HEAD');
    const g = realGate(t);

    // Main moves (the flaky-tests fix lands): the round merges it in and the gate runs again, no click.
    const mainSha = t.landOnMain('fix.txt', 'fixed\n');
    await t.svc.keepCurrent();
    expect(t.parents(wt)).toEqual([before, mainSha]);
    await vi.waitFor(() => expect(t.agents.get('a1')?.verification?.state).toBe('verified'), { timeout: 10_000, interval: 20 });
    expect(g.checksRun).toHaveBeenCalledTimes(1);
    expect(g.comments).toEqual([`Main moved (${mainSha.slice(0, 7)}): checking again`]);
    expect(g.notifyReady).toHaveBeenCalledWith('a1', { outcome: 'verified' });

    // The same head again: nothing more.
    await t.svc.keepCurrent();
    expect(g.checksRun).toHaveBeenCalledTimes(1);
    expect(g.comments).toHaveLength(1);
    await g.close();
  });

  it('acceptance with Keep branches current on and a plan limit as main moves: nothing is merged meanwhile, and once the limit resets the head is merged, checked and Verified', async () => {
    const t = repo({ keepCurrent: true });
    const wt = t.agent('a1', 'a.txt', 'a\n', { verification: FAILED_NOT_OURS });
    const before = run(wt, 'rev-parse', 'HEAD');
    const g = realGate(t);
    g.setLimited(true);

    const mainSha = t.landOnMain('fix.txt', 'fixed\n');
    await t.svc.keepCurrent();
    // The retry waits, and Keep branches current leaves the branch to it: the head stays untried.
    expect(run(wt, 'rev-parse', 'HEAD')).toBe(before);
    expect(g.checksRun).not.toHaveBeenCalled();
    expect(t.agents.get('a1')?.verification?.state).toBe('failed');

    g.setLimited(false);
    await t.svc.keepCurrent();
    expect(t.parents(wt)).toEqual([before, mainSha]);
    await vi.waitFor(() => expect(t.agents.get('a1')?.verification?.state).toBe('verified'), { timeout: 10_000, interval: 20 });
    expect(g.checksRun).toHaveBeenCalledTimes(1);
    expect(g.comments).toEqual([`Main moved (${mainSha.slice(0, 7)}): checking again`]);
    await g.close();
  });

  it('a Gate failed agent whose own tests failed is not touched', async () => {
    const t = repo({ keepCurrent: false });
    const { mainRetry: _m, ...own } = FAILED_NOT_OURS;
    const wt = t.agent('a1', 'a.txt', 'a\n', { verification: own });
    const head = run(wt, 'rev-parse', 'HEAD');
    const f = fakeGate();
    t.svc.gateRetry = f.gate;
    t.landOnMain('m.txt', 'm\n');
    expect(await t.svc.retryGateFailed('a1')).toBe('skipped');
    await t.svc.keepCurrent();
    expect(run(wt, 'rev-parse', 'HEAD')).toBe(head);
    expect(f.started).toEqual([]);
    await t.svc.dispose();
  });

  it('main that has not moved past the failed work brings nothing back', async () => {
    const t = repo({ keepCurrent: false });
    t.agent('a1', 'a.txt', 'a\n', { verification: FAILED_NOT_OURS });
    const f = fakeGate();
    t.svc.gateRetry = f.gate;
    expect(await t.svc.retryGateFailed('a1')).toBe('skipped');
    expect(f.started).toEqual([]);
    await t.svc.dispose();
  });

  it('a retry a plan limit or a restart stopped tries again on the head the branch already has, with no new merge', async () => {
    const t = repo({ keepCurrent: false });
    const wt = t.agent('a1', 'a.txt', 'a\n', { verification: { ...FAILED_NOT_OURS, mainRetry: { cause: 'no-change', checks: ['test'], again: true } } });
    const head = run(wt, 'rev-parse', 'HEAD');
    const f = fakeGate();
    t.svc.gateRetry = f.gate;
    expect(await t.svc.retryGateFailed('a1')).toBe('started');
    expect(f.started).toEqual([run(t.main, 'rev-parse', 'HEAD')]);
    expect(run(wt, 'rev-parse', 'HEAD')).toBe(head);
    await t.svc.dispose();
  });

  it('a conflict merges nothing: "Conflicts with main" for Ask to resolve, that head is not tried again; under Autopilot the gate takes it as a round', async () => {
    const t = repo({ keepCurrent: false });
    const onConflict = vi.fn(async () => true);
    t.svc.onBaseConflict = onConflict;
    const wt = t.agent('a1', 'shared.txt', 'agent line\nline 2\n', { verification: FAILED_NOT_OURS });
    const head = run(wt, 'rev-parse', 'HEAD');
    const f = fakeGate();
    t.svc.gateRetry = f.gate;
    const mainSha = t.landOnMain('shared.txt', 'main line\nline 2\n');
    expect(await t.svc.retryGateFailed('a1')).toBe('conflicts');
    expect(run(wt, 'rev-parse', 'HEAD')).toBe(head);
    expect(t.agents.get('a1')?.baseConflict).toMatchObject({ target: 'main', targetSha: mainSha, files: ['shared.txt'] });
    expect(f.tried).toEqual([mainSha]);
    expect(f.started).toEqual([]);
    // Not under Autopilot: a person asks the agent (Review › Ask to resolve).
    expect(onConflict).not.toHaveBeenCalled();
    expect(await t.svc.retryGateFailed('a1')).toBe('skipped');

    // Under Autopilot, a new conflicting head goes to the gate as a round.
    t.update('a1', { autopilot: { boardId: 'b1', cardId: 'c1' } });
    const next = t.landOnMain('shared.txt', 'main line 2\nline 2\n');
    expect(await t.svc.retryGateFailed('a1')).toBe('conflicts');
    expect(onConflict).toHaveBeenCalledWith('a1');
    expect(f.tried).toEqual([mainSha, next]);
    await t.svc.dispose();
  });
});

/**
 * Work that lands on its own never waits on conflicts (ADR 0038 amendment 2026-12-09): with Keep branches current
 * off, the round still probes the waiting branch of an agent whose work lands without a person, and its conflicts
 * with what it lands on go to it as a gated round; a held send is tried again on the next round, within maxRounds.
 */
describe('GitService: work that lands on its own sends its conflicts with main to the agent', { timeout: 60_000 }, () => {
  const AUTOPILOT = { autopilot: { boardId: 'b1', cardId: 'c1' } } as const;

  /** The real verification gate (checks on, reviewer off), wired to GitService as core does. */
  function gate(t: ReturnType<typeof repo>) {
    const gitWork = new Set<Promise<unknown>>();
    const tracked = <T,>(p: Promise<T>): Promise<T> => {
      gitWork.add(p);
      const done = () => void gitWork.delete(p);
      p.then(done, done);
      return p;
    };
    let limited = false;
    const verification = new VerificationService({
      settings: { get: () => t.settings },
      agents: {
        get: (id) => t.agents.get(id),
        spec: () => undefined,
        list: () => [...t.agents.values()],
        send: async () => {},
        setVerification: (id, v) => t.update(id, { verification: v }),
      },
      projects: { get: () => t.project },
      checks: { planned: async () => ({ run: true }), run: async () => {}, idle: async () => {}, cancel: () => true, output: async () => ({ text: '' }) },
      reviewer: { whyNot: () => undefined, start: async () => ({}), cancel: async () => {}, onEnded: () => () => {} },
      sendFeedback: () => true,
      fingerprint: async (id) => {
        const w = t.agents.get(id)?.worktreePath;
        return w ? tracked(worktreeFingerprint(w)) : undefined;
      },
      accountLimited: () => limited,
      reverifyDelayMs: 0,
      notifyReady: () => {},
    });
    t.onSummary((a) => verification.noteSummary(a));
    t.svc.onKeptCurrent = (id) => verification.noteWorkChanged(id);
    // As core wires it: a refused send says why, so the next round can try it again.
    t.svc.onBaseConflict = (id) => verification.conflictRoundWhy(id, () => t.svc.askToResolve(id, 'keep-current'));
    return {
      verification,
      setLimited: (l: boolean) => void (limited = l),
      close: async () => {
        verification.dispose();
        await t.svc.dispose();
        while (gitWork.size) await Promise.allSettled([...gitWork]);
      },
    };
  }

  const verifiedOn = async (wt: string): Promise<AgentVerification> => ({
    state: 'verified',
    round: 0,
    maxRounds: 3,
    checks: 'passed',
    reviewer: 'off',
    startedAt: 1,
    finishedAt: 2,
    fingerprint: (await worktreeFingerprint(wt)).slice(0, 100),
  });
  const kept = (t: ReturnType<typeof repo>) => t.tracked.filter(([n]) => n === 'branch_kept_current').map(([, p]) => p);

  it('acceptance: keep-current off, Merge into main, started by a person from a card on an Autopilot board; another branch lands and this Verified branch gets its conflicts as a gated round with no click', async () => {
    const t = repo({ keepCurrent: false });
    t.landing.mode = { p1: 'merge_main' } as never;
    t.svc.onAutopilotBoard = (id) => id === 'a2';
    const wt1 = t.agent('a1', 'shared.txt', 'line one from a1\nline 2\n');
    const wt2 = t.agent('a2', 'shared.txt', 'line one from a2\nline 2\n');
    t.update('a1', { verification: await verifiedOn(wt1) });
    t.update('a2', { verification: await verifiedOn(wt2) });
    const head2 = run(wt2, 'rev-parse', 'HEAD');
    const g = gate(t);
    expect(t.svc.landsOnItsOwn(t.agents.get('a2')!)).toBe(true);
    expect(t.svc.landsOnItsOwn(t.agents.get('a1')!)).toBe(false);

    // a1 lands (as the local landing queue merges it); the round that follows a local merge runs on its own.
    expect((await t.svc.mergeLocal('a1')).ok).toBe(true);
    const mainSha = run(t.main, 'rev-parse', 'HEAD');
    await t.svc.keepCurrent();

    // Nothing merged into a2's branch; the conflicts went to it as a gated round.
    expect(run(wt2, 'rev-parse', 'HEAD')).toBe(head2);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toMatchObject({ id: 'a2', msg: { kind: 'merge-conflicts', target: 'main', targetSha: mainSha, files: ['shared.txt'], keepCurrent: true } });
    expect(t.agents.get('a2')?.verification).toMatchObject({ state: 'fixing', fixing: 'conflicts', round: 1, maxRounds: 3 });
    expect(t.agents.get('a2')?.mergeConflict).toMatchObject({ target: 'main', targetSha: mainSha });
    expect(t.agents.get('a2')?.baseConflict).toBeUndefined();
    expect(kept(t)).toEqual([{ outcome: 'conflicts_sent', pr: false, gated: true }]);
    await g.close();
  });

  it('a send refused because the account is rate-limited is held and sent on the next round for the same main commit', async () => {
    const t = repo({ keepCurrent: false });
    t.landing.mode = { p1: 'merge_main' } as never;
    t.agent('a1', 'shared.txt', 'agent line\nline 2\n', AUTOPILOT);
    const g = gate(t);
    g.setLimited(true);
    const mainSha = t.landOnMain('shared.txt', 'main line\nline 2\n');

    await t.svc.keepCurrent();
    expect(t.sent).toEqual([]);
    expect(t.agents.get('a1')?.baseConflict).toMatchObject({ targetSha: mainSha, held: { reason: 'rate_limit', tries: 1 } });
    expect(t.agents.get('a1')?.verification?.state).toBeUndefined();
    expect(t.notes.at(-1)).toMatchObject({ level: 'warning', message: expect.stringContaining('its account is rate-limited. oIDE tries again on the next round.') });

    // The limit resets; main has not moved. The next round sends it.
    g.setLimited(false);
    await t.svc.keepCurrent();
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toMatchObject({ id: 'a1', msg: { kind: 'merge-conflicts', targetSha: mainSha } });
    expect(t.agents.get('a1')?.verification).toMatchObject({ state: 'fixing', fixing: 'conflicts' });
    expect(kept(t)).toEqual([
      { outcome: 'conflicts_held', pr: false, gated: false, reason: 'rate_limit' },
      { outcome: 'conflicts_sent', pr: false, gated: true },
    ]);
    await g.close();
  });

  it(`after maxRounds held tries on one main commit it stops trying and says so`, async () => {
    const t = repo({ keepCurrent: false });
    t.landing.mode = { p1: 'merge_main' } as never;
    t.agent('a1', 'shared.txt', 'agent line\nline 2\n', AUTOPILOT);
    const g = gate(t);
    g.setLimited(true);
    t.landOnMain('shared.txt', 'main line\nline 2\n');

    for (let i = 0; i < 5; i++) await t.svc.keepCurrent();
    expect(t.sent).toEqual([]);
    expect(t.agents.get('a1')?.baseConflict?.held).toMatchObject({ reason: 'rate_limit', tries: 3, gaveUp: true });
    expect(kept(t)).toEqual([
      { outcome: 'conflicts_held', pr: false, gated: false, reason: 'rate_limit' },
      { outcome: 'conflicts_held', pr: false, gated: false, reason: 'rate_limit' },
      { outcome: 'conflicts_held', pr: false, gated: false, reason: 'gave_up' },
    ]);
    // Said when first held, and once when oIDE stopped.
    const said = t.notes.filter((n) => n.message.includes('could not send Agent a1 its conflicts'));
    expect(said).toHaveLength(2);
    expect(said[1]!.message).toContain('It tried 3 times on this commit; over to you (Ask to resolve).');

    // Main moves: a new conflict, tried afresh.
    g.setLimited(false);
    const moved = t.landOnMain('shared.txt', 'main line again\nline 2\n');
    await t.svc.keepCurrent();
    expect(t.sent[0]).toMatchObject({ id: 'a1', msg: { targetSha: moved } });
    await g.close();
  });

  it('over its budget stays held for the person: not tried again on the same commit', async () => {
    const t = repo({ keepCurrent: false });
    t.landing.mode = { p1: 'merge_main' } as never;
    t.agent('a1', 'shared.txt', 'agent line\nline 2\n', { ...AUTOPILOT, budget: { over: 'tokens' } } as never);
    const g = gate(t);
    t.landOnMain('shared.txt', 'main line\nline 2\n');
    await t.svc.keepCurrent();
    await t.svc.keepCurrent();
    expect(t.sent).toEqual([]);
    expect(t.agents.get('a1')?.baseConflict?.held).toMatchObject({ reason: 'budget', tries: 1 });
    expect(kept(t)).toEqual([{ outcome: 'conflicts_held', pr: false, gated: false, reason: 'budget' }]);
    await g.close();
  });

  it('Pull request with auto-merge: an open PR that merge-tree shows conflicting with origin/main is sent at once, and PR auto-fix does not send the same head again', async () => {
    const t = repo({ keepCurrent: false });
    t.landing.mode = { p1: 'pull_request' } as never;
    t.landing.autoMerge = { p1: { on: true } } as never;
    (t.settings.agents.autoFixPrs as { conflicts: boolean }).conflicts = true;
    const wt = t.agent('a1', 'shared.txt', 'agent line\nline 2\n', AUTOPILOT);
    run(wt, 'push', '-q', '-u', 'origin', 'oide/a1');
    const headSha = run(wt, 'rev-parse', 'HEAD');
    t.update('a1', { pr: { ...PR, headSha, baseBranch: 'main' } });
    const originMain = t.landOnMain('shared.txt', 'main line\nline 2\n', true);
    run(t.main, 'fetch', '-q', 'origin');
    let sends = 0;
    t.svc.onBaseConflict = async (id) => {
      sends++;
      await t.svc.askToResolve(id, 'keep-current');
      return true;
    };

    // GitHub has not said `conflicting` yet: the round sends it anyway.
    expect(await t.svc.keepBranchCurrent('a1')).toBe('conflicts');
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toMatchObject({ id: 'a1', msg: { kind: 'merge-conflicts', target: 'origin/main', targetSha: originMain, keepCurrent: true } });
    expect(kept(t)).toEqual([{ outcome: 'conflicts_sent', pr: true, gated: true }]);

    // The agent ends its turn; GitHub now says the PR conflicts, on the same head: PR auto-fix sends nothing.
    t.update('a1', { mergeConflict: undefined });
    await t.svc.autoFixPr(t.agents.get('a1')!, { ...t.agents.get('a1')!.pr!, mergeable: 'conflicting' });
    expect(t.sent).toHaveLength(1);
    // Nor does the next round, for the same head.
    expect(await t.svc.keepBranchCurrent('a1')).toBe('conflicts');
    expect(sends).toBe(1);
    expect(t.sent).toHaveLength(1);
    await t.svc.dispose();
  });

  it('a PR head PR auto-fix already sent is not sent again by the round', async () => {
    const t = repo({ keepCurrent: false });
    t.landing.mode = { p1: 'pull_request' } as never;
    t.landing.autoMerge = { p1: { on: true } } as never;
    (t.settings.agents.autoFixPrs as { conflicts: boolean }).conflicts = true;
    const wt = t.agent('a1', 'shared.txt', 'agent line\nline 2\n', AUTOPILOT);
    run(wt, 'push', '-q', '-u', 'origin', 'oide/a1');
    const headSha = run(wt, 'rev-parse', 'HEAD');
    t.landOnMain('shared.txt', 'main line\nline 2\n', true);
    run(t.main, 'fetch', '-q', 'origin');
    t.update('a1', { pr: { ...PR, headSha, baseBranch: 'main', mergeable: 'conflicting' } });
    await t.svc.autoFixPr(t.agents.get('a1')!, t.agents.get('a1')!.pr!);
    expect(t.sent).toHaveLength(1);
    t.update('a1', { mergeConflict: undefined, prFix: undefined });
    const onConflict = vi.fn(async () => true as const);
    t.svc.onBaseConflict = onConflict;
    expect(await t.svc.keepBranchCurrent('a1')).toBe('conflicts');
    expect(onConflict).not.toHaveBeenCalled();
    expect(t.sent).toHaveLength(1);
    await t.svc.dispose();
  });

  it('nothing changes with landing Manual, or for an agent on no Autopilot board: no probe, Ask to resolve as today', async () => {
    // Manual landing, even for an Autopilot agent.
    const t = repo({ keepCurrent: false });
    const onConflict = vi.fn(async () => true);
    t.svc.onBaseConflict = onConflict;
    t.agent('a1', 'shared.txt', 'agent line\nline 2\n', AUTOPILOT);
    // Merge into main, but started by a person and on no Autopilot board.
    t.agent('a2', 'shared.txt', 'other line\nline 2\n');
    t.svc.onAutopilotBoard = () => false;
    t.landOnMain('shared.txt', 'main line\nline 2\n');
    expect(t.svc.landsOnItsOwn(t.agents.get('a1')!)).toBe(false);
    expect(await t.svc.keepBranchCurrent('a1')).toBe('skipped');
    t.landing.mode = { p1: 'merge_main' } as never;
    expect(t.svc.landsOnItsOwn(t.agents.get('a2')!)).toBe(false);
    expect(await t.svc.keepBranchCurrent('a2')).toBe('skipped');
    // Pull request without auto-merge: a person merges, so nothing either.
    t.landing.mode = { p1: 'pull_request' } as never;
    expect(t.svc.landsOnItsOwn(t.agents.get('a1')!)).toBe(false);
    await t.svc.keepCurrent();
    expect(onConflict).not.toHaveBeenCalled();
    expect(t.sent).toEqual([]);
    expect(t.agents.get('a1')?.baseConflict).toBeUndefined();
    expect(t.agents.get('a2')?.baseConflict).toBeUndefined();
    await t.svc.dispose();
  });

  it('with keep-current off a clean branch behind main is only probed: nothing merged (landing merges it)', async () => {
    const t = repo({ keepCurrent: false });
    t.landing.mode = { p1: 'merge_main' } as never;
    const wt = t.agent('a1', 'a.txt', 'a\n', AUTOPILOT);
    const head = run(wt, 'rev-parse', 'HEAD');
    t.landOnMain('m.txt', 'm\n');
    expect(await t.svc.keepBranchCurrent('a1')).toBe('behind');
    expect(run(wt, 'rev-parse', 'HEAD')).toBe(head);
    expect(t.tracked).toEqual([]);
    await t.svc.dispose();
  });

  it('acceptance: keep-current on, Merge into main, two Verified agents and main moves; the clean one is left to landing with no gate, the conflicting one gets its conflict round', async () => {
    const t = repo();
    t.landing.mode = { p1: 'merge_main' } as never;
    const wt1 = t.agent('a1', 'a.txt', 'a\n');
    const wt2 = t.agent('a2', 'shared.txt', 'line one from a2\nline 2\n');
    t.update('a1', { verification: await verifiedOn(wt1) });
    t.update('a2', { verification: await verifiedOn(wt2) });
    const v1 = t.agents.get('a1')!.verification!;
    const head1 = run(wt1, 'rev-parse', 'HEAD');
    const head2 = run(wt2, 'rev-parse', 'HEAD');
    const g = gate(t);
    const kept1 = vi.fn();
    const onKept = t.svc.onKeptCurrent!;
    t.svc.onKeptCurrent = (id) => (kept1(id), onKept(id));

    const mainSha = t.landOnMain('shared.txt', 'line one from main\nline 2\n');
    await t.svc.keepCurrent();

    // a1: nothing merged, no re-verify; still Verified on the same fingerprint (the merge queue merges and checks it).
    expect(run(wt1, 'rev-parse', 'HEAD')).toBe(head1);
    expect(kept1).not.toHaveBeenCalled();
    expect(t.agents.get('a1')?.verification).toEqual(v1);
    // a2: its conflicts went to it as a gated round at once.
    expect(run(wt2, 'rev-parse', 'HEAD')).toBe(head2);
    expect(t.sent).toEqual([{ id: 'a2', msg: expect.objectContaining({ kind: 'merge-conflicts', target: 'main', targetSha: mainSha, keepCurrent: true }) }]);
    expect(t.agents.get('a2')?.verification).toMatchObject({ state: 'fixing', fixing: 'conflicts', round: 1 });
    expect(kept(t)).toEqual([
      { outcome: 'left_for_landing', pr: false, gated: false },
      { outcome: 'conflicts_sent', pr: false, gated: true },
    ]);
    // The next round on the same commit of main counts nothing again.
    await t.svc.keepCurrent();
    expect(kept(t)).toHaveLength(2);
    expect(t.agents.get('a1')?.verification).toEqual(v1);
    await g.close();
  });

  it('keep-current on, Merge into main, but a PR is open for the branch: origin/main is merged in as before', async () => {
    const t = repo();
    t.landing.mode = { p1: 'merge_main' } as never;
    const kept1 = vi.fn();
    t.svc.onKeptCurrent = kept1;
    const wt = t.agent('a1', 'a.txt', 'a\n', { pr: PR });
    const originMain = t.landOnMain('m.txt', 'm\n', true);
    expect(await t.svc.keepBranchCurrent('a1')).toBe('merged');
    expect(t.parents(wt)[1]).toBe(originMain);
    expect(kept1).toHaveBeenCalledWith('a1');
    await t.svc.dispose();
  });

  it('keep-current on, Pull request: a clean branch behind main is still merged and re-verified', async () => {
    const t = repo({ openPr: 'verified' });
    const kept1 = vi.fn();
    t.svc.onKeptCurrent = kept1;
    const wt = t.agent('a1', 'a.txt', 'a\n');
    const originMain = t.landOnMain('m.txt', 'm\n', true);
    expect(await t.svc.keepBranchCurrent('a1')).toBe('merged');
    expect(t.parents(wt)[1]).toBe(originMain);
    expect(kept1).toHaveBeenCalledWith('a1');
    expect(kept(t)).toEqual([{ outcome: 'merged', pr: false, gated: false }]);
    await t.svc.dispose();
  });
});

// The merge queue end to end (local-landing-testkit: real repositories, GitService, gate and queue; fake checks).
describe('Keep branches current with Merge into main: the merge queue checks each landing once', { timeout: 360_000 }, () => {
  afterEach(cleanUp);

  it('acceptance: three Verified agents land one after another with keep-current on; each later one is merged up and checked once, by landing', async () => {
    const t = await setup({ agents: ['a1', 'a2', 'a3'], keepCurrent: true });
    // As core wires it: a branch keep-current merged main into re-verifies on its own.
    const keptCurrent = vi.fn();
    t.git.onKeptCurrent = (id) => {
      keptCurrent(id);
      t.verification.noteWorkChanged(id);
    };
    t.landing.start();
    await vi.waitFor(() => expect(t.merged).toEqual(['a1', 'a2', 'a3']), WAIT);
    // a1 held main already; a2 and a3 each got main merged in by landing and were checked once, on the tree they landed.
    expect(t.checkedTrees).toEqual([
      { agent: 'a2', files: ['a1', 'a2'] },
      { agent: 'a3', files: ['a1', 'a2', 'a3'] },
    ]);
    expect(keptCurrent).not.toHaveBeenCalled();
    await t.dispose();
  });
});

describe('Verification gate pre-flight: conflicts with main before the checks (real worktrees)', { timeout: 60_000 }, () => {
  const AUTOPILOT = { autopilot: { boardId: 'b1', cardId: 'c1' } } as const;

  /** The real gate (checks on, reviewer off) with the pre-flight wired to GitService as core wires it. */
  function gate(t: ReturnType<typeof repo>) {
    const gitWork = new Set<Promise<unknown>>();
    const tracked = <T,>(p: Promise<T>): Promise<T> => {
      gitWork.add(p);
      const done = () => void gitWork.delete(p);
      p.then(done, done);
      return p;
    };
    const checksRun = vi.fn(async (id: string) => {
      t.update(id, { checksRun: { state: 'done', trigger: 'submit', startedAt: 3, finishedAt: 4, checks: [{ id: 'test', name: 'pnpm test', status: 'passed', exitCode: 0 }] } });
    });
    const reviewerStart = vi.fn(async () => ({}));
    const outcomes: string[] = [];
    const verification = new VerificationService({
      settings: { get: () => t.settings },
      agents: {
        get: (id) => t.agents.get(id),
        spec: () => undefined,
        list: () => [...t.agents.values()],
        send: async () => {},
        setVerification: (id, v) => t.update(id, { verification: v }),
      },
      projects: { get: () => t.project },
      checks: { planned: async () => ({ run: true }), run: checksRun, idle: async () => {}, cancel: () => true, output: async () => ({ text: '' }) },
      reviewer: { whyNot: () => undefined, start: reviewerStart, cancel: async () => {}, onEnded: () => () => {} },
      sendFeedback: () => true,
      fingerprint: async (id) => {
        const w = t.agents.get(id)?.worktreePath;
        return w ? tracked(worktreeFingerprint(w)) : undefined;
      },
      preflight: {
        applies: (id) => {
          const a = t.agents.get(id);
          return !!a && t.svc.landsOnItsOwn(a);
        },
        check: (id) => tracked(t.svc.baseConflictPreflight(id)),
        resolve: (id, pf) => tracked(t.svc.preflightConflicts(id, pf)),
        send: (id) => tracked(t.svc.askToResolve(id, 'keep-current')),
        onOutcome: (_id, o) => void outcomes.push(o),
      },
      reverifyDelayMs: 60_000,
      notifyReady: () => {},
    });
    t.onSummary((a) => verification.noteSummary(a));
    /** submit_for_review as the reducer applies it: oIDE's conflict marks clear, the turn ends. */
    const submit = (id: string) => {
      expect(verification.noteSubmitted(id)).toBe(true);
      t.update(id, { status: 'ready-for-review', mergeConflict: undefined, baseConflict: undefined });
      verification.noteTurnEnded(id);
    };
    return {
      verification,
      checksRun,
      reviewerStart,
      outcomes,
      submit,
      close: async () => {
        verification.dispose();
        await t.svc.dispose();
        while (gitWork.size) await Promise.allSettled([...gitWork]);
      },
    };
  }

  it('acceptance: an Autopilot agent with landing Merge into main submits a branch that conflicts with main; no check or reviewer runs, the conflicts are round 1, and after it resolves them the checks run and it is Verified', async () => {
    const t = repo({ keepCurrent: false });
    t.landing.mode = { p1: 'merge_main' } as never;
    t.verification.reviewer = false;
    const wt = t.agent('a1', 'shared.txt', 'line one from a1\nline 2\n', { status: 'running', ...AUTOPILOT });
    const mainSha = t.landOnMain('shared.txt', 'line one from main\nline 2\n');
    const head = run(wt, 'rev-parse', 'HEAD');
    const g = gate(t);

    g.submit('a1');
    // The round shows as `fixing` while its message goes out; done once it is sent.
    await vi.waitFor(() => expect(g.outcomes).toEqual(['conflicts_sent']), { timeout: 10_000, interval: 20 });
    expect(g.checksRun).not.toHaveBeenCalled();
    expect(g.reviewerStart).not.toHaveBeenCalled();
    expect(t.agents.get('a1')?.verification).toMatchObject({ state: 'fixing', fixing: 'conflicts', round: 1, maxRounds: 3 });
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toMatchObject({ id: 'a1', msg: { kind: 'merge-conflicts', target: 'main', targetSha: mainSha, files: ['shared.txt'], keepCurrent: true } });
    expect(t.agents.get('a1')?.mergeConflict).toMatchObject({ target: 'main', targetSha: mainSha });
    expect(g.outcomes).toEqual(['conflicts_sent']);
    // Read-only: nothing was merged into the branch.
    expect(run(wt, 'rev-parse', 'HEAD')).toBe(head);

    // The agent works: merges main, resolves, commits, and submits again.
    t.update('a1', { status: 'running' });
    try {
      run(wt, 'merge', '-q', '--no-edit', 'main');
    } catch {
      // The conflict this round is about.
    }
    writeFileSync(join(wt, 'shared.txt'), 'line one from a1 and main\nline 2\n');
    run(wt, 'add', '-A');
    run(wt, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-edit');
    g.submit('a1');
    await vi.waitFor(() => expect(t.agents.get('a1')?.verification?.state).toBe('verified'), { timeout: 10_000, interval: 20 });
    expect(g.checksRun).toHaveBeenCalledTimes(1);
    expect(t.agents.get('a1')?.verification).toMatchObject({ state: 'verified', round: 1, checks: 'passed' });
    expect(t.sent).toHaveLength(1);
    expect(g.outcomes).toEqual(['conflicts_sent', 'clean']);
    await g.close();
  });

  it('add/add-only conflicts with keep-both on: kept both in the branch with no agent turn, then the checks run on the merged tree', async () => {
    const t = repo({ keepCurrent: false });
    t.landing.mode = { p1: 'merge_main' } as never;
    const wt = t.agent('a1', 'shared.txt', 'line 1\nline 2\nrow one\n', { status: 'running', ...AUTOPILOT });
    t.landOnMain('shared.txt', 'line 1\nline 2\nrow two\n');
    const g = gate(t);

    g.submit('a1');
    await vi.waitFor(() => expect(t.agents.get('a1')?.verification?.state).toBe('verified'), { timeout: 10_000, interval: 20 });
    expect(t.sent).toEqual([]);
    expect(g.checksRun).toHaveBeenCalledTimes(1);
    // Main's row first, then the branch's.
    expect(readFileSync(join(wt, 'shared.txt'), 'utf8')).toBe('line 1\nline 2\nrow two\nrow one\n');
    expect(t.parents(wt)).toHaveLength(2);
    expect(t.agents.get('a1')?.keptBoth).toMatchObject({ target: 'main' });
    expect(t.agents.get('a1')?.baseConflict).toBeUndefined();
    expect(t.agents.get('a1')?.verification).toMatchObject({ state: 'verified', round: 0 });
    expect(g.outcomes).toEqual(['kept_both']);
    await g.close();
  });

  it('behind but clean: nothing merged, the checks run as today; with landing Manual there is no pre-flight', async () => {
    const t = repo({ keepCurrent: false });
    t.landing.mode = { p1: 'merge_main' } as never;
    const wt = t.agent('a1', 'a.txt', 'a\n', { status: 'running', ...AUTOPILOT });
    t.landOnMain('b.txt', 'b\n');
    const head = run(wt, 'rev-parse', 'HEAD');
    const g = gate(t);
    g.submit('a1');
    await vi.waitFor(() => expect(t.agents.get('a1')?.verification?.state).toBe('verified'), { timeout: 10_000, interval: 20 });
    expect(run(wt, 'rev-parse', 'HEAD')).toBe(head);
    expect(g.checksRun).toHaveBeenCalledTimes(1);
    expect(g.outcomes).toEqual(['behind_clean']);

    // Landing Manual: a conflicting branch goes through the checks as before.
    t.landing.mode = {} as never;
    t.agent('a2', 'shared.txt', 'line one from a2\nline 2\n', { status: 'running', ...AUTOPILOT });
    t.landOnMain('shared.txt', 'line one from main\nline 2\n');
    g.submit('a2');
    await vi.waitFor(() => expect(t.agents.get('a2')?.verification?.state).toBe('verified'), { timeout: 10_000, interval: 20 });
    expect(g.checksRun).toHaveBeenCalledTimes(2);
    expect(t.sent).toEqual([]);
    expect(g.outcomes).toEqual(['behind_clean']);
    await g.close();
  });
});
