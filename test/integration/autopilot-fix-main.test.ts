import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GhCli, type GhRun } from '../../packages/git/src/index.js';
import type { AgentSummary, KanbanBoard } from '../../packages/protocol/src/index.js';
import { cleanup, git, makeRepo, startHarness, tempDir, waitFor, type Harness } from './harness.js';

/**
 * Fix main on its own, end to end (autopilot.md › Fix main on its own), like the line test: plain Node, the
 * real IPC router and services, tools/fake-claude as every agent.
 *
 * Main fails a declared check (fixed.txt is missing). An approved card's agent submits; the gate finds the
 * check failing on its branch and on main (`base-failing`), which records main failing: Autopilot holds the
 * other approved card, and oIDE adds one fixer card at the top of the queue, approved by the setting. Autopilot
 * starts the fixer despite the hold; the fixer writes fixed.txt (fake-claude's fix-checks: the failing output
 * quoted on the card carries its scenario tag); its gate passes on its branch; it lands (local landing, or the
 * forge's auto-merge while main's CI is red); main is looked at at once, the hold ends, the card is Shipped and
 * Autopilot starts the held card, with no restart.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

/**
 * Fails until fixed.txt is in the tree, with an assertion (so it counts as main failing without a setup), and
 * the scenario tag fake-claude acts on: the fixer card quotes this output, so the fixer runs fix-checks.
 */
const MAIN_CHECK = {
  id: 'main-ok',
  name: 'Build',
  command: `node -e "if (!require('fs').existsSync('fixed.txt')) { console.log('AssertionError: fixed.txt is missing [fake-scenario:fix-checks]'); process.exit(1) }"`,
  timeoutSec: 60,
};

const PR_BASE = 71;

/** A check that passes on main: only main's CI is red. */
const PASSING_CHECK = { id: 'main-ok', name: 'Build', command: 'node -e "process.exit(0)"', timeoutSec: 60 };

/**
 * A fake GitHub behind `gh` (as in autopilot-line.test.ts): pull requests by head branch, read from the bare origin;
 * workflow runs on main (`gh run list`, `gh run view --json jobs`, `gh run view --log-failed`) as the test sets them.
 */
class FakeForge {
  readonly calls: string[][] = [];
  /** Main's workflow runs, newest first, in `gh run list --json` form. */
  runs: Array<{ databaseId: number; workflowName: string; status: string; conclusion: string; url: string; headSha: string; event: string; createdAt: string }> = [];
  /** A failed run's jobs and the log of its failed steps. */
  jobs: Array<{ databaseId: number; name: string; conclusion: string; url: string; steps: Array<{ name: string }> }> = [];
  log = '';
  private runSeq = 100;
  /** A finished push run of CI on `sha`, newest. */
  ciRun(sha: string, conclusion: 'success' | 'failure'): number {
    const id = ++this.runSeq;
    this.runs.unshift({ databaseId: id, workflowName: 'CI', status: 'completed', conclusion, url: `https://github.com/o/r/actions/runs/${id}`, headSha: sha, event: 'push', createdAt: new Date(Date.now() + id * 1000).toISOString() });
    return id;
  }
  private readonly prs = new Map<string, { number: number; state: 'OPEN' | 'MERGED'; base: string; autoMerge?: string; mergeCommit?: string }>();
  private next = PR_BASE;
  constructor(private readonly bare: string) {}
  url = (n: number) => `https://github.com/o/r/pull/${n}`;
  head(branch: string): string | undefined {
    try {
      return git(this.bare, 'rev-parse', `refs/heads/${branch}`);
    } catch {
      return undefined;
    }
  }
  of(prefix: string[]): string[][] {
    return this.calls.filter((c) => prefix.every((p, i) => c[i] === p));
  }
  merge(branch: string): string {
    const pr = this.prs.get(branch)!;
    const sha = this.head(branch)!;
    git(this.bare, 'update-ref', `refs/heads/${pr.base}`, sha);
    Object.assign(pr, { state: 'MERGED', mergeCommit: sha });
    return sha;
  }
  run = async (args: string[]): Promise<GhRun> => {
    this.calls.push(args);
    const ok = (stdout = ''): GhRun => ({ stdout, stderr: '', code: 0 });
    const fail = (stderr: string): GhRun => ({ stdout: '', stderr, code: 1 });
    const [a, b] = args;
    if (a === '--version') return ok('gh version 2.80.0 (fake)\n');
    if (a === 'auth' && b === 'status') return ok();
    if (a === 'repo' && b === 'view') return ok(JSON.stringify({ url: 'https://github.com/o/r' }));
    if (a === 'pr' && b === 'view') {
      const branch = args[2]!;
      const pr = this.prs.get(branch);
      if (!pr) return fail(`no pull requests found for branch "${branch}"`);
      return ok(
        JSON.stringify({
          state: pr.state,
          number: pr.number,
          url: this.url(pr.number),
          isDraft: false,
          mergeCommit: pr.mergeCommit ? { oid: pr.mergeCommit } : null,
          statusCheckRollup: [],
          mergeable: 'MERGEABLE',
          headRefOid: this.head(branch),
          baseRefName: pr.base,
          autoMergeRequest: pr.autoMerge ? { mergeMethod: pr.autoMerge.toUpperCase() } : null,
        }),
      );
    }
    if (a === 'pr' && b === 'create') {
      const opt = (f: string) => args[args.indexOf(f) + 1];
      const branch = opt('--head')!;
      if (!this.head(branch)) return fail(`pull request create failed: branch ${branch} was not pushed`);
      const number = this.next++;
      this.prs.set(branch, { number, state: 'OPEN', base: opt('--base') ?? 'main' });
      return ok(`${this.url(number)}\n`);
    }
    if (a === 'pr' && b === 'merge') {
      const entry = [...this.prs.entries()].find(([, p]) => String(p.number) === args[2]);
      if (!entry) return fail('no pull request found');
      const [branch, pr] = entry;
      if (!args.includes('--auto')) return fail('fake forge: oIDE must never merge without --auto');
      const pinned = args[args.indexOf('--match-head-commit') + 1];
      if (pinned !== this.head(branch)) return fail('Head branch was modified. Review and try the merge again.');
      pr.autoMerge = (['squash', 'merge', 'rebase'].find((m) => args.includes(`--${m}`)) ?? 'merge') as string;
      return ok();
    }
    // No runs set: `gh run list` fails, as before this fake knew runs (the watcher keeps what it saw).
    if (a === 'run' && b === 'list') return this.runs.length ? ok(JSON.stringify(this.runs)) : fail('fake gh: no runs');
    if (a === 'run' && b === 'view' && args.includes('--log-failed')) return ok(this.log);
    if (a === 'run' && b === 'view' && args.includes('jobs')) return ok(JSON.stringify({ jobs: this.jobs }));
    if (a === 'api') {
      const path = args.at(-1)!;
      if (/\/branches\/[^/]+\/protection$/.test(path)) return ok(JSON.stringify({ required_status_checks: { contexts: ['ci'] }, required_pull_request_reviews: { required_approving_review_count: 1 } }));
      if (/\/rules\/branches\//.test(path)) return ok('[]');
    }
    return fail(`fake gh: unsupported command: ${args.join(' ')}`);
  };
}

/** A trusted project whose main fails Build, the check accepted, a board with Autopilot's clock under the test's control. */
async function project(landing: 'merge_main' | 'pull_request', check: typeof MAIN_CHECK = MAIN_CHECK) {
  const repo = makeRepo();
  const bare = tempDir('oide-int-origin-');
  dirs.push(repo, bare);
  mkdirSync(join(repo, '.oide'), { recursive: true });
  writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: [check] }, null, 2));
  writeFileSync(join(repo, '.oide', 'permissions.json'), JSON.stringify({ version: 1, allow: ['Bash(npm test)', 'Bash(git add:*)'] }, null, 2));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'oide config');
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', '-u', 'origin', 'main');

  const forge = new FakeForge(bare);
  const clock = { now: Date.now() };
  const h = await startHarness({ confirm: 'accept', autopilotNow: () => clock.now, gh: new GhCli({ run: forge.run }) });
  open.push(h);
  dirs.push(h.userData);
  h.allowOpen(repo);
  const p = (await h.call('projects.open', { path: repo }))!;
  const info = await h.call('checks.forProject', { projectId: p.id });
  await h.call('checks.accept', { projectId: p.id, hash: info.hash });
  // A project whose check has run before (about a second): a gate run then waits a moment for the other approved cards'
  // submissions, not the 3 minutes of a project never measured (gate batches, verification.md › What feeds the planner).
  h.services.store.ui.kv.set(`checks:typical:${p.id}`, { [check.id]: [1000, 1000, 1000] });
  await h.call('settings.update', {
    patch: {
      agents: {
        maxRunning: 3,
        // Triage before dispatch (ADR 0057, on by default) is off: an approved card starts without a triage agent's verdict.
        autopilot: { triage: false },
        verification: { checks: true, reviewer: false, maxRounds: 3 },
        landing:
          landing === 'merge_main'
            ? { mode: { [p.id]: 'merge_main' }, localMerge: { [p.id]: { push: false } } }
            : { mode: { [p.id]: 'pull_request' }, autoMerge: { [p.id]: { on: true, method: 'squash', withoutRequiredChecks: false, holdWhileMainRed: true } } },
      },
    },
  });
  const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id, location: 'app-data' });
  return { h, repo, bare, forge, clock, project: p, board };
}

const autopilotAgents = async (h: Harness): Promise<AgentSummary[]> => (await h.call('agents.list', undefined)).filter((a) => a.autopilot);
const live = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);
const boardOf = async (h: Harness, id: string): Promise<KanbanBoard> => (await h.services.artifacts.readBoard(id)).board;
const columnOf = (b: KanbanBoard, cardId: string) => b.columns.find((c) => c.id === b.cards.find((x) => x.id === cardId)?.column)?.name;
const status = async (h: Harness, boardId: string) => (await h.call('autopilot.status', { boardId })).boards.find((b) => b.boardId === boardId)!;
/** Let Autopilot's clock pass the one-minute pace and evaluate. */
async function nextMinute(h: Harness, clock: { now: number }) {
  clock.now += 61_000;
  await h.services.autopilot.evaluate();
}

/**
 * The common start: two approved cards; the first starts, its gate finds Build failing on main too, the hold
 * starts, and oIDE adds the fixer card at the top of the queue. Returns the fixer once Autopilot started it.
 */
async function untilFixerStarts(t: Awaited<ReturnType<typeof project>>) {
  const { h, clock, board } = t;
  const added = await h.call('artifacts.boardApply', {
    id: board.id,
    ops: [
      { op: 'add_card', title: 'First card', column: 'Approved', body: 'Add feature.txt. [fake-scenario:review]' },
      { op: 'add_card', title: 'Second card', column: 'Approved', body: 'Add feature.txt. [fake-scenario:review]' },
    ],
  });
  const [first, second] = added.results.map((r) => r.cardId!) as [string, string];
  await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
  const a1 = await waitFor(async () => (await autopilotAgents(h)).find((a) => a.autopilot?.cardId === first), 'the first Autopilot agent');
  await waitFor(async () => (await live(h, a1.id))?.verification?.state === 'base-failing', 'the first agent waits for main (base-failing)', 45_000);

  // Main fails Build: one fixer card, at the top of the queue, approved by the setting.
  const fixer = await waitFor(async () => (await boardOf(h, board.id)).cards.find((c) => c.title.startsWith('Fix main: Build fails on ')), 'the fixer card');
  const b = await boardOf(h, board.id);
  expect(b.cards.filter((c) => c.title.startsWith('Fix main:'))).toHaveLength(1);
  expect(b.cards.filter((c) => c.column === b.roles!.queue)[0]!.id).toBe(fixer.id);
  expect(fixer.body).toContain('AssertionError: fixed.txt is missing');
  // The card is on the board a moment before oIDE records its ticket (the board write comes first, the ticket needs
  // its card id), so the setting's approval is waited for, not read on the same tick as the card.
  const approval = await waitFor(async () => (await h.call('artifacts.boardApprovals', { id: board.id })).cards[fixer.id], 'the setting approves the fixer card');
  expect(approval).toMatchObject({ state: 'approved', by: 'setting' });

  // Autopilot starts it within a minute (the pace), while the second card stays held.
  await nextMinute(h, clock);
  const fx = await waitFor(async () => (await autopilotAgents(h)).find((a) => a.autopilot?.cardId === fixer.id), 'the fixer agent');
  expect(fx.autopilot).toMatchObject({ mainFix: true });
  expect(fx.mode).not.toBe('bypassPermissions');
  await nextMinute(h, clock);
  expect((await autopilotAgents(h)).some((a) => a.autopilot?.cardId === second)).toBe(false);
  expect(await status(h, board.id)).toMatchObject({ holding: 'main_failing', mainFailing: 'Build', mainFix: { state: 'fixing', agentId: fx.id } });
  return { fixer, fx, second };
}

describe('Fix main on its own, end to end (main services, fake-claude)', () => {
  it('local landing: the fixer lands on its own, the hold ends and Autopilot starts the held card, no restart', async () => {
    const t = await project('merge_main');
    const { h, clock, board, repo } = t;
    const { fixer, fx, second } = await untilFixerStarts(t);

    // Its gate passes on its branch (never base-failing), local landing merges it, the hold ends.
    await waitFor(async () => !(await live(h, fx.id)), 'the fixer merged and archived', 60_000);
    expect(await h.call('agents.getArchived', { agentId: fx.id })).toMatchObject({ autopilot: { mainFix: true }, archived: { reason: 'merged' }, verification: { state: 'verified' } });
    expect(git(repo, 'show', 'HEAD:fixed.txt')).toContain('fixed');
    await waitFor(async () => !(await status(h, board.id)).mainFix && (await status(h, board.id)).holding !== 'main_failing', 'the hold ends', 45_000);
    await waitFor(async () => columnOf(await boardOf(h, board.id), fixer.id) === 'Shipped', 'the fixer card Shipped');

    // The next approved card starts, with no restart.
    const a2 = await waitFor(async () => {
      await nextMinute(h, clock);
      return (await autopilotAgents(h)).find((a) => a.autopilot?.cardId === second);
    }, 'the held card starts');
    expect(a2.autopilot?.mainFix).toBeUndefined();
    expect(h.emitErrors).toEqual([]);
  }, 150_000);

  it("the forge's auto-merge: asked for the fixer while main's CI is red, never for other work; the merge ends the hold", async () => {
    const t = await project('pull_request');
    const { h, clock, board, forge, project: p } = t;
    // Main's CI is red (as MainCiWatcher last saw it): the auto-merge holds everything else.
    h.services.store.ui.kv.set(`main-ci:${p.id}`, { branch: 'main', workflows: { CI: { state: 'red', runId: 9, headSha: 'f'.repeat(40) } }, checkedAt: Date.now() });
    expect(h.services.git.mainCiHold?.(p.id, 'main', 'agt-someone-else')).toBe(true);
    const { fixer, fx, second } = await untilFixerStarts(t);
    expect(h.services.git.mainCiHold?.(p.id, 'main', fx.id)).toBe(false);

    // Verified → the PR opened by oIDE → auto-merge asked for its verified head, despite the red CI.
    const opened = await waitFor(async () => {
      const s = await live(h, fx.id);
      return s?.pr?.openedBy === 'oide' && s;
    }, 'the fixer PR opened by oIDE', 60_000);
    await h.services.git.prs.poll('manual');
    await waitFor(() => forge.of(['pr', 'merge']).length > 0, 'auto-merge asked for the fixer');
    expect(forge.of(['pr', 'merge'])[0]).toEqual(expect.arrayContaining(['pr', 'merge', String(opened.pr!.number), '--auto']));

    // The forge merges; the agent is archived `merged`; main is fetched and looked at; the hold ends.
    forge.merge(opened.branch!);
    await h.services.git.prs.poll('manual');
    await waitFor(async () => !(await live(h, fx.id)), 'the fixer archived');
    await waitFor(async () => (await status(h, board.id)).holding !== 'main_failing' && !(await status(h, board.id)).mainFix, 'the hold ends', 45_000);
    await waitFor(async () => columnOf(await boardOf(h, board.id), fixer.id) === 'Shipped', 'the fixer card Shipped');
    await waitFor(async () => {
      await nextMinute(h, clock);
      return (await autopilotAgents(h)).find((a) => a.autopilot?.cardId === second);
    }, 'the held card starts');
    expect(h.emitErrors).toEqual([]);
  }, 150_000);
});

/**
 * Red CI on main goes through the same fixer (autopilot.md › Fix main on its own › Red CI on main). MainCiWatcher
 * reads main's runs from the fake gh; the failed job's log carries fake-claude's fix-checks tag, so the fixer
 * writes fixed.txt, its gate passes, local landing merges it, and the next run on main is green.
 */
describe('Fix main on its own: red CI on main, end to end (fake gh)', () => {
  const tip = (repo: string) => git(repo, 'rev-parse', 'HEAD');
  /** CI fails on `sha`: a job that ran and failed, the log of its failed step. */
  function redCi(forge: FakeForge, sha: string): number {
    const id = forge.ciRun(sha, 'failure');
    forge.jobs = [{ databaseId: 7, name: 'test', conclusion: 'failure', url: `https://github.com/o/r/actions/runs/${id}/job/7`, steps: [{ name: 'Run tests' }] }];
    forge.log = 'test\tRun tests\tAssertionError: fixed.txt is missing [fake-scenario:fix-checks]';
    return id;
  }
  const fixAgents = async (h: Harness) => (await autopilotAgents(h)).filter((a) => a.autopilot?.mainFix);

  it('a red run on main starts one fixer, which lands; the next run is green, the card gets "main is green again" and is Shipped', async () => {
    const t = await project('merge_main', PASSING_CHECK);
    const { h, clock, board, forge, repo, project: p } = t;
    await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
    forge.ciRun(git(repo, 'rev-parse', 'HEAD~1'), 'success');
    const runId = redCi(forge, tip(repo));

    await h.services.mainCi.poll(p.id);
    let b = await boardOf(h, board.id);
    const fixer = b.cards.find((c) => c.title.startsWith('Fix main: CI fails on '))!;
    expect(fixer).toBeDefined();
    // Not the watcher's own card in Proposed: one fixer card, at the top of the queue, approved by the setting.
    expect(b.cards.filter((c) => c.title.includes('is failing:'))).toHaveLength(0);
    expect(b.cards.filter((c) => c.column === b.roles!.queue)[0]!.id).toBe(fixer.id);
    expect(fixer.body).toContain(`https://github.com/o/r/actions/runs/${runId}`);
    expect(fixer.body).toContain(`- [test](https://github.com/o/r/actions/runs/${runId}/job/7)`);
    expect(fixer.body).toContain('oide config');
    expect(fixer.body).toContain('AssertionError: fixed.txt is missing');
    expect(forge.of(['run', 'view', String(runId), '--log-failed'])).toHaveLength(1);
    expect((await h.call('artifacts.boardApprovals', { id: board.id })).cards[fixer.id]).toMatchObject({ state: 'approved', by: 'setting' });
    expect((await h.call('git.mainCi', { projectId: p.id })).workflows).toEqual([expect.objectContaining({ name: 'CI', state: 'red', card: { boardId: board.id, cardId: fixer.id } })]);

    // Autopilot starts it; it lands on its own.
    await nextMinute(h, clock);
    const fx = await waitFor(async () => (await autopilotAgents(h)).find((a) => a.autopilot?.cardId === fixer.id), 'the fixer agent');
    expect(fx.autopilot).toMatchObject({ mainFix: true });
    await waitFor(async () => !(await live(h, fx.id)), 'the fixer merged and archived', 60_000);
    expect(git(repo, 'show', 'HEAD:fixed.txt')).toContain('fixed');

    // A look while CI on the fix has not run yet: still red on the old commit, the fixer is not failed.
    await h.services.mainCi.poll(p.id);
    expect(h.services.mainFix.ticket(p.id)).toMatchObject({ state: 'landed' });

    // CI runs on the fix and passes.
    forge.ciRun(tip(repo), 'success');
    await h.services.mainCi.poll(p.id);
    b = await boardOf(h, board.id);
    expect(b.cards.find((c) => c.id === fixer.id)!.comments.map((c) => c.text)).toContain('main is green again.');
    expect(columnOf(b, fixer.id)).toBe('Shipped');
    expect(h.services.mainFix.ticket(p.id)).toMatchObject({ state: 'done', agentId: fx.id });
    expect(await fixAgents(h)).toHaveLength(0);
    expect(b.cards.filter((c) => c.title.startsWith('Fix main:'))).toHaveLength(1);
    expect(h.emitErrors).toEqual([]);
  }, 150_000);

  it('CI still red on the fix merge commit (its card already Shipped): the fixer failed, back in review, and no second fixer', async () => {
    const t = await project('merge_main', PASSING_CHECK);
    const { h, clock, board, forge, repo, project: p } = t;
    await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
    forge.ciRun(git(repo, 'rev-parse', 'HEAD~1'), 'success');
    redCi(forge, tip(repo));
    await h.services.mainCi.poll(p.id);
    const fixer = (await boardOf(h, board.id)).cards.find((c) => c.title.startsWith('Fix main: CI fails on '))!;
    await nextMinute(h, clock);
    const fx = await waitFor(async () => (await autopilotAgents(h)).find((a) => a.autopilot?.cardId === fixer.id), 'the fixer agent');
    await waitFor(async () => !(await live(h, fx.id)), 'the fixer merged and archived', 60_000);
    // Board-follow shipped the card on the merge, before CI ran on it.
    await waitFor(async () => columnOf(await boardOf(h, board.id), fixer.id) === 'Shipped', 'the fixer card Shipped');

    // CI runs on the fix's merge commit and fails: the watcher sees a closed card and a newer run.
    const merge = tip(repo);
    const runId = redCi(forge, merge);
    await h.services.mainCi.poll(p.id);
    expect(h.services.mainFix.ticket(p.id)).toMatchObject({ state: 'failed', failedSha: merge, agentId: fx.id });
    const b = await waitFor(async () => {
      const x = await boardOf(h, board.id);
      return columnOf(x, fixer.id) === 'In review' && x;
    }, 'the fixer card back in review');
    expect(b.cards.filter((c) => c.title.startsWith('Fix main:'))).toHaveLength(1);
    expect(b.cards.filter((c) => c.title.includes('is failing:'))).toHaveLength(0);
    expect(b.cards.find((c) => c.id === fixer.id)!.comments.map((c) => c.text).at(-1)).toContain('The fixer stopped: CI on main still fails after its fix landed.');
    expect((await h.call('git.mainCi', { projectId: p.id })).workflows[0]).toMatchObject({ state: 'red', card: { cardId: fixer.id } });
    expect(forge.of(['run', 'view', String(runId), '--log-failed'])).toHaveLength(0);

    // Looks again, a minute later: nothing more starts.
    await h.services.mainCi.poll(p.id);
    await nextMinute(h, clock);
    await nextMinute(h, clock);
    expect(await fixAgents(h)).toHaveLength(0);
    expect((await boardOf(h, board.id)).cards.filter((c) => c.title.startsWith('Fix main:'))).toHaveLength(1);
    expect(h.emitErrors).toEqual([]);
  }, 150_000);

  it('a local hold and a red CI run on the same commit share one fixer', async () => {
    const t = await project('merge_main');
    const { h, clock, board, forge, repo, project: p } = t;
    const added = await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'First card', column: 'Approved', body: 'Add feature.txt. [fake-scenario:review]' }] });
    const first = added.results[0]!.cardId!;
    await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
    const a1 = await waitFor(async () => (await autopilotAgents(h)).find((a) => a.autopilot?.cardId === first), 'the first Autopilot agent');
    await waitFor(async () => (await live(h, a1.id))?.verification?.state === 'base-failing', 'main fails Build (base-failing)', 45_000);
    const fixer = await waitFor(async () => (await boardOf(h, board.id)).cards.find((c) => c.title.startsWith('Fix main: Build fails on ')), 'the fixer card');

    // CI is red on the same commit: it joins the fixer's card, no second card, no second agent.
    const runId = redCi(forge, tip(repo));
    await h.services.mainCi.poll(p.id);
    let b = await boardOf(h, board.id);
    expect(b.cards.filter((c) => c.title.startsWith('Fix main:'))).toHaveLength(1);
    expect(b.cards.filter((c) => c.title.includes('is failing:'))).toHaveLength(0);
    expect(b.cards.find((c) => c.id === fixer.id)!.comments.map((c) => c.text)).toContain(`CI on \`main\` fails on this commit too: CI: test. https://github.com/o/r/actions/runs/${runId} This fixer fixes both.`);
    expect((await h.call('git.mainCi', { projectId: p.id })).workflows[0]).toMatchObject({ state: 'red', card: { cardId: fixer.id } });
    expect((await h.call('artifacts.boardApprovals', { id: board.id })).cards[fixer.id]).toMatchObject({ state: 'approved', by: 'setting' });

    await nextMinute(h, clock);
    const fx = await waitFor(async () => (await autopilotAgents(h)).find((a) => a.autopilot?.cardId === fixer.id), 'the fixer agent');
    await waitFor(async () => !(await live(h, fx.id)), 'the fixer merged and archived', 60_000);
    // Main passes Build again; CI has not run on the fix yet: the fixer is landed, not done.
    await waitFor(async () => (await status(h, board.id)).holding !== 'main_failing', 'the hold ends', 45_000);
    expect(h.services.mainFix.ticket(p.id)).toMatchObject({ state: 'landed' });

    forge.ciRun(tip(repo), 'success');
    await h.services.mainCi.poll(p.id);
    b = await boardOf(h, board.id);
    expect(b.cards.find((c) => c.id === fixer.id)!.comments.map((c) => c.text)).toContain('main is green again.');
    // One fixer for both: the one agent, no other started.
    expect(h.services.mainFix.ticket(p.id)).toMatchObject({ state: 'done', agentId: fx.id, checks: [{ name: 'Build' }], ci: { workflows: ['CI'] } });
    expect(await fixAgents(h)).toHaveLength(0);
    expect(b.cards.filter((c) => c.title.startsWith('Fix main:'))).toHaveLength(1);
    expect(h.emitErrors).toEqual([]);
  }, 150_000);
});
