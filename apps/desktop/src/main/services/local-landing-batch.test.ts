import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitError } from '@oide/git';
import type { AgentSummary } from '@oide/protocol';
import { cleanUp, conflictOnA1, pushFromElsewhere, run, setup, WAIT, withoutGitIdentity } from './local-landing-testkit.js';

/**
 * Local landing, Batches (ADR 0038 amendment 2026-12-11) end to end: real repositories, GitService, verification gate
 * and landing worktree; only the check commands are fakes (`batchCheck` for the batch's one run, `failWhen` for an
 * agent's own gate). The waits poll a state: see local-landing-testkit.ts for why these take seconds.
 */

afterEach(cleanUp);

type T = Awaited<ReturnType<typeof setup>>;
const landedNotice = (t: T, n: number) => vi.waitFor(() => expect(t.notices.filter((x) => x.message.startsWith('Merged '))).toHaveLength(n), WAIT);
/** A check that answers when the test says so; `started` resolves once it runs. */
function heldCheck() {
  let answer!: (ok: boolean) => void;
  let begin!: () => void;
  const started = new Promise<void>((r) => (begin = r));
  let first = true;
  return {
    started,
    answer: (ok: boolean) => answer(ok),
    /** The first run waits; later ones pass. */
    run: () => {
      if (!first) return true;
      first = false;
      begin();
      return new Promise<boolean>((r) => (answer = r));
    },
  };
}

describe('LocalLandingService: batches (ADR 0038)', { timeout: 360_000 }, () => {
  it('three Verified agents: one checks run on a tree with all three, one push, a merge commit each in queue order, and each can be reverted', async () => {
    const t = await setup({ agents: ['a1', 'a2', 'a3'], push: true, batch: 4 });
    const before = run(t.bare, 'rev-parse', 'main').trim();
    t.landing.start();
    await landedNotice(t, 3);
    expect(t.batchTrees).toEqual([['a1', 'a2', 'a3']]);
    // No agent's own gate ran again.
    expect(t.checkedTrees).toEqual([]);
    expect(t.originLog()).toEqual(['Merge oide/a3 (Agent a3)', 'Merge oide/a2 (Agent a2)', 'Merge oide/a1 (Agent a1)', 'base']);
    // The whole chain went out in one push: origin/main moved once, straight from where it was.
    const reflog = run(t.main, 'reflog', 'show', '--format=%H %gs', 'origin/main').trim().split('\n');
    expect(reflog).toHaveLength(2);
    expect(reflog[1]).toContain(before);
    expect(t.mainLog()).toEqual(t.originLog());
    expect(t.merged).toEqual(['a1', 'a2', 'a3']);
    expect(t.tracked).toEqual(['pushed', 'pushed', 'pushed']);
    expect(t.checkout).toEqual(['checkout_followed']);
    expect(t.batchEnds).toEqual([{ outcome: 'landed', size: 3 }]);
    expect(t.notices.map((n) => n.message)).toEqual(['a1', 'a2', 'a3'].map((id) => `Merged Agent ${id} into main and pushed it (checked together with 2 others).`));
    const checking = t.statuses.flatMap((s) => s.projects).find((p) => p.batch);
    expect(checking).toMatchObject({ current: { agentId: 'a1', step: 'batch-checking' }, batch: ['a1', 'a2', 'a3'], queued: [] });
    expect(t.landing.status().projects[0]).not.toHaveProperty('batch');

    // Each merge names its own agent's part: reverting one leaves the others, in any order.
    for (const [i, id] of [[1, 'a2'], [0, 'a1'], [2, 'a3']] as const) {
      await t.landing.revert(t.notices[i]!.revert!.mergeId);
      expect(t.onOrigin(`${id}.txt`)).toBeUndefined();
      if (id === 'a2') expect([t.onOrigin('a1.txt'), t.onOrigin('a3.txt')]).toEqual(['a1 work\n', 'a3 work\n']);
    }
    expect(t.onOrigin('base.txt')).toBe('base\n');
    await t.dispose();
  });

  it('at most N together; the rest wait for the next batch', async () => {
    const held = heldCheck();
    const t = await setup({ agents: ['a1', 'a2', 'a3'], batch: 2, batchCheck: held.run });
    t.landing.start();
    await held.started;
    expect(t.landing.status().projects[0]).toMatchObject({ batch: ['a1', 'a2'], queued: ['a3'] });
    held.answer(true);
    await landedNotice(t, 3);
    expect(t.batchTrees).toEqual([['a1', 'a2']]);
    // a3 was alone by then: main went into its branch and its own gate checked it.
    expect(t.checkedTrees).toEqual([{ agent: 'a3', files: ['a1', 'a2', 'a3'] }]);
    expect(t.merged).toEqual(['a1', 'a2', 'a3']);
    await t.dispose();
  });

  it('a member that conflicts with one before it is left out; the others land together, then it goes on its own and its conflicts go to the agent', async () => {
    const sentTo: string[] = [];
    const t = await setup({ agents: ['a1', 'a2', 'a3'], batch: 4, autopilot: ['a2'], onConflicts: async (id) => sentTo.push(id) > 0 });
    await conflictOnA1(t, 'a2');
    t.landing.start();
    await vi.waitFor(() => expect(sentTo).toEqual(['a2']), WAIT);
    expect(t.batchTrees).toEqual([['a1', 'a3']]);
    expect(t.merged).toEqual(['a1', 'a3']);
    expect(t.batchEnds).toEqual([{ outcome: 'landed', size: 2 }]);
    expect(t.live.get('a2')?.baseConflict?.files).toEqual(['a1.txt']);
    expect(t.mainLog()).toEqual(['Merge oide/a3 (Agent a3)', 'Merge oide/a1 (Agent a1)', 'base']);
    await t.dispose();
  });

  it('the checks fail because of one member: nothing lands together, all go one at a time, and only that one is sent back by its own gate', async () => {
    const t = await setup({ agents: ['a1', 'a2', 'a3'], batch: 4, failWhen: { agent: 'a2', file: 'base2.txt' }, batchCheck: (files) => !files.includes('a2') });
    // Main moved since they were Verified, and a2's work breaks on the new main.
    writeFileSync(join(t.main, 'base2.txt'), 'newer main\n');
    run(t.main, 'add', '-A');
    run(t.main, 'commit', '-q', '-m', 'newer main');
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged', 'checks_failed', 'merged']), WAIT);
    expect(t.batchTrees).toEqual([['a1', 'a2', 'a3']]);
    expect(t.batchEnds).toEqual([{ outcome: 'failed', size: 3 }]);
    expect(t.logs.find((l) => l.msg.startsWith('Landing batch did not pass'))?.data).toMatchObject({ size: 3, checks: ['pnpm test'] });
    expect(t.merged).toEqual(['a1', 'a3']);
    expect(t.sent).toEqual([{ id: 'a2', msg: expect.objectContaining({ kind: 'check-failure', round: 1 }) }]);
    expect(t.live.get('a2')?.verification).toMatchObject({ state: 'fixing' });
    expect(existsSync(join(t.main, 'a2.txt'))).toBe(false);
    await t.dispose();
  });

  it('two changes that pass alone and fail together: the first lands alone, the second’s own checks fail on the new main and it is sent back', async () => {
    const t = await setup({ batch: 4, failWhen: { agent: 'a2', file: 'a1.txt' }, batchCheck: (files) => !(files.includes('a1') && files.includes('a2')) });
    t.landing.start();
    await vi.waitFor(() => expect(t.tracked).toEqual(['merged', 'checks_failed']), WAIT);
    expect(t.batchEnds).toEqual([{ outcome: 'failed', size: 2 }]);
    expect(t.merged).toEqual(['a1']);
    expect(t.notices[0]!.message).toBe('Merged Agent a1 into main (verified).');
    expect(t.sent.map((s) => s.id)).toEqual(['a2']);
    await t.dispose();
  });

  it('work a gate batch found to fail only together lands one at a time, never in a landing batch', async () => {
    // a1 and a2 pass alone and fail together; a batch of them would fail here too.
    const t = await setup({ agents: ['a1', 'a2', 'a3'], batch: 4, landsAlone: ['a1', 'a2'], batchCheck: (files) => !(files.includes('a1') && files.includes('a2')) });
    t.landing.start();
    await landedNotice(t, 3);
    expect(t.batchTrees).toEqual([]);
    expect(t.batchEnds).toEqual([]);
    expect(t.merged).toEqual(['a1', 'a2', 'a3']);
    await t.dispose();
  });

  it('a member’s worktree changes during the check: it is cancelled, nothing lands, and the batch is built again without it', async () => {
    const held = heldCheck();
    const t = await setup({ agents: ['a1', 'a2', 'a3'], batch: 4, batchCheck: held.run });
    const tip = run(t.main, 'rev-parse', 'main').trim();
    t.landing.start();
    await held.started;
    const wt = t.live.get('a2')!.worktreePath!;
    writeFileSync(join(wt, 'a2.txt'), 'a person edits this\n');
    expect(run(t.main, 'rev-parse', 'main').trim()).toBe(tip);
    // As core's checkout watcher says it.
    t.landing.noteWorktreeChanged(wt);
    await landedNotice(t, 2);
    expect(t.batchTrees).toEqual([['a1', 'a2', 'a3'], ['a1', 'a3']]);
    expect(t.batchEnds).toEqual([{ outcome: 'abandoned', size: 3 }, { outcome: 'landed', size: 2 }]);
    expect(t.merged).toEqual(['a1', 'a3']);
    expect(readFileSync(join(wt, 'a2.txt'), 'utf8')).toBe('a person edits this\n');
    await t.dispose();
  });

  it('a member that starts working, or whose card is closed, cancels the check at once; the others are left alone meanwhile', async () => {
    const closed: string[] = [];
    const held = heldCheck();
    const t = await setup({ agents: ['a1', 'a2', 'a3'], batch: 4, batchCheck: held.run, cardClosed: closed, keepCurrent: true });
    t.landing.start();
    await held.started;
    expect(['a1', 'a2', 'a3'].map((id) => t.landing.inBatch(id))).toEqual([true, true, true]);
    // Keep branches current leaves the members as they are, though main moved.
    writeFileSync(join(t.main, 'local.txt'), 'x\n');
    run(t.main, 'add', '-A');
    run(t.main, 'commit', '-q', '-m', 'local');
    expect(await t.git.keepBranchCurrent('a1')).toBe('skipped');
    run(t.main, 'reset', '-q', '--hard', 'HEAD~1');
    closed.push('a3');
    t.landing.noteCardsChanged();
    await landedNotice(t, 2);
    expect(t.batchEnds).toEqual([{ outcome: 'abandoned', size: 3 }, { outcome: 'landed', size: 2 }]);
    expect(t.merged).toEqual(['a1', 'a2']);
    expect(t.landing.inBatch('a3')).toBe(false);
    await t.dispose();
  });

  it('another clone pushes during the check: nothing lands, and the next batch is built on the new tip', async () => {
    let moved = '';
    const t: T = await setup({ batch: 4, push: true, batchCheck: () => (moved ||= pushFromElsewhere(t, false), true) });
    t.landing.start();
    await landedNotice(t, 2);
    expect(t.batchEnds).toEqual([{ outcome: 'remote_moved', size: 2 }, { outcome: 'landed', size: 2 }]);
    expect(t.batchTrees).toEqual([['a1', 'a2'], ['a1', 'a2']]);
    expect(t.originLog()).toEqual(['Merge oide/a2 (Agent a2)', 'Merge oide/a1 (Agent a1)', 'release', 'base']);
    expect(run(t.bare, 'merge-base', 'main', moved).trim()).toBe(moved);
    await t.dispose();
  });

  it('a fixer of a failing main lands first and alone; the others are then checked together', async () => {
    const t = await setup({ agents: ['a1', 'a2', 'a3'], fixers: ['a3'], batch: 4 });
    t.landing.start();
    await landedNotice(t, 3);
    expect(t.merged).toEqual(['a3', 'a1', 'a2']);
    expect(t.notices[0]!.message).toBe('Merged Agent a3 into main (verified).');
    expect(t.batchTrees).toEqual([['a1', 'a2', 'a3']]);
    expect(t.batchEnds).toEqual([{ outcome: 'landed', size: 2 }]);
    await t.dispose();
  });

  it('paused while it is checked: the check finishes, nothing is advanced, and Resume lands it without another check', async () => {
    const held = heldCheck();
    const t = await setup({ batch: 4, batchCheck: held.run });
    t.landing.start();
    await held.started;
    t.landing.setPaused(true);
    held.answer(true);
    await t.landing.evaluate();
    expect(t.mainLog()).toEqual(['base']);
    expect(t.merged).toEqual([]);
    t.landing.setPaused(false);
    await landedNotice(t, 2);
    expect(t.batchTrees).toHaveLength(1);
    await t.dispose();
  });

  it('push off, a person’s uncommitted changes in the way of one member: only that one waits, the others land on their own', async () => {
    const t = await setup({ batch: 4 });
    writeFileSync(join(t.main, 'a1.txt'), 'mine, not committed\n');
    t.landing.start();
    await vi.waitFor(() => expect(t.merged).toEqual(['a2']), WAIT);
    expect(t.batchEnds).toEqual([{ outcome: 'abandoned', size: 2 }]);
    expect(t.tracked).toEqual(['blocked_uncommitted', 'merged']);
    expect(readFileSync(join(t.main, 'a1.txt'), 'utf8')).toBe('mine, not committed\n');
    rmSync(join(t.main, 'a1.txt'));
    await t.dispose();
  });

  const noIdent = () => new GitError('git commit-tree failed: fatal: empty ident name (for <>) not allowed', ['commit-tree'], 128, 'Author identity unknown\n\n*** Please tell me who you are.\n\nfatal: empty ident name (for <>) not allowed\n', '');

  it('no git identity: the queue holds before a batch is built; once it is set, they land together', async () => {
    const home = withoutGitIdentity();
    const t = await setup({ batch: 4, identity: false });
    const stack = vi.spyOn(t.git, 'stackForBatch');
    await t.landing.evaluate();
    expect(stack).not.toHaveBeenCalled();
    expect(t.landing.status().projects[0]).toMatchObject({ holding: 'no_identity', queued: ['a1', 'a2'] });
    home.setIdentity();
    await t.landing.evaluate();
    await landedNotice(t, 2);
    expect(t.batchEnds).toEqual([{ outcome: 'landed', size: 2 }]);
    expect(t.landing.status().projects[0]).not.toHaveProperty('holding');
    await t.dispose();
  });

  it('git without an identity while a batch is built, though it had one when asked: the same hold, no try, and both land later', async () => {
    let now = 1_000_000;
    const t = await setup({ batch: 4, now: () => now });
    const stack = vi.spyOn(t.git, 'stackForBatch').mockRejectedValueOnce(noIdent());
    await t.landing.evaluate();
    const st = t.landing.status().projects[0]!;
    expect(st).toMatchObject({ holding: 'no_identity', queued: ['a1', 'a2'] });
    expect([st.retrying, st.stopped, st.batch]).toEqual([undefined, undefined, undefined]);
    expect(t.tracked).toEqual([]);
    // Not again at once, whatever wakes the queue; the next tick does.
    await t.landing.evaluate();
    expect(stack).toHaveBeenCalledTimes(1);
    now += 60_000;
    await t.landing.evaluate();
    await landedNotice(t, 2);
    expect(t.batchEnds).toEqual([{ outcome: 'landed', size: 2 }]);
    expect(t.landing.status().projects[0]).not.toHaveProperty('holding');
    await t.dispose();
  });

  it('git without an identity while a checked batch lands: the same hold, and it lands later without another check', async () => {
    let now = 1_000_000;
    const t = await setup({ batch: 4, trees: true, now: () => now });
    vi.spyOn(t.git, 'landBatch').mockRejectedValueOnce(noIdent());
    await t.landing.evaluate();
    await vi.waitFor(() => expect(t.landing.status().projects[0]).toMatchObject({ holding: 'no_identity', queued: ['a1', 'a2'] }), WAIT);
    expect(t.tracked).toEqual([]);
    now += 60_000;
    await t.landing.evaluate();
    await landedNotice(t, 2);
    expect(t.batchTrees).toHaveLength(1);
    expect(t.batchEnds).toEqual([{ outcome: 'abandoned', size: 2 }, { outcome: 'landed', size: 2, reused: true }]);
    await t.dispose();
  });

  it('a project that leaves Merge into main drops its batch, and its landing worktree goes', async () => {
    const held = heldCheck();
    const t = await setup({ batch: 4, batchCheck: held.run });
    t.landing.start();
    await held.started;
    const dir = t.landingChecks.dirOf('p1');
    expect(existsSync(dir)).toBe(true);
    (t.settings.agents.landing as { mode: Record<string, string> }).mode = { p1: 'manual' };
    await t.landing.evaluate();
    await vi.waitFor(() => expect(existsSync(dir)).toBe(false), WAIT);
    await vi.waitFor(() => expect(run(t.main, 'worktree', 'list')).not.toContain('landing-checks'), WAIT);
    expect(t.mainLog()).toEqual(['base']);
    expect((t.live.get('a1') as AgentSummary).verification?.state).toBe('verified');
    await t.dispose();
  });
});
