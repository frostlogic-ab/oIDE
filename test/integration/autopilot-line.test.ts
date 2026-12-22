import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GhCli, type GhRun } from '../../packages/git/src/index.js';
import type { AgentEvent, AgentSummary, KanbanBoard } from '../../packages/protocol/src/index.js';
import { cleanup, git, makeRepo, startHarness, tempDir, waitFor as waitForUpTo, type Harness } from './harness.js';

/**
 * The Autopilot line, end to end (autopilot.md › The line, end to end). Ten cards built the stations
 * one by one, each with its own tests; this file drives a card through all of them in one run, in plain
 * Node, through the real IPC router and services, with tools/fake-claude as every agent and a fake
 * forge behind a real `GhCli` (it answers the `gh` command lines oIDE runs; the branch is really pushed
 * to a bare origin). The seams are what it is for: board-follow vs the gate, the gate vs landing, the
 * fingerprint between verify and publish, the flow events, the approval spent once.
 *
 * Happy path: approved card → Autopilot start (no click, never Bypass, approval spent, In progress) →
 * a check fails once and the builder fixes it → the reviewer leaves one acceptance criterion unmet and
 * the builder fixes it → Verified, In review, the PR opened by oIDE, the PR comment on the card →
 * auto-merge asked once for the verified head on a protected base → the forge merges → archived
 * `merged`, the card Shipped → the flow trail, lead time and first-pass yield. Every station records
 * itself; the test fails if one is missing or out of order.
 *
 * Negative runs: a change to `.github/workflows/` ends `needs-person` and nothing is published; a
 * rate-limited account starts nothing; a second approved card waits for the slot.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  deadline = Infinity;
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

/**
 * The running test's own time budget. No wait outlives it, so a station that stalls fails with its name
 * ("Timed out waiting for …") instead of an anonymous test timeout: a 45-second wait started late in a
 * 60-second test used to hit the test's limit first and leave no trace of where the line stopped.
 */
let deadline = Infinity;
const waitFor = <T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, timeoutMs = 20_000): Promise<T> =>
  waitForUpTo(fn, what, Math.max(0, Math.min(timeoutMs, deadline - Date.now())));

/** Fails until fixed.txt is in the worktree (the builder's fix-checks turn writes it). */
const FIXED_CHECK = {
  id: 'fixed',
  name: 'fixed.txt exists',
  command: `node -e "const fs = require('fs'); const ok = !fs.existsSync('feature.txt') || fs.existsSync('fixed.txt'); console.log(ok ? 'fixed.txt is there' : 'fixed.txt is missing'); process.exit(ok ? 0 : 1)"`,
  timeoutSec: 60,
};
const PASSING_CHECK = { id: 'ok', name: 'Passes', command: 'node -e "process.exit(0)"', timeoutSec: 60 };

const CRITERIA = ['feature.txt exists', 'It says feature', 'A test covers it'];
/** What the person wrote on the card: the work, its acceptance criteria, and fake-claude's scenario tags. */
const cardBody = (scenario = 'review') =>
  `Add feature.txt. [fake-scenario:${scenario}] [fake-reviewer:reviewer-criteria]\n\n## Acceptance criteria\n\n${CRITERIA.map((c) => `- [ ] ${c}`).join('\n')}`;

const PR_BASE = 41;

/**
 * A fake GitHub behind `gh`: answers the command lines `GhCli` runs (pr view/create/merge, api for the
 * base branch's rules, repo view), keeps pull requests by head branch, and reads head commits from the
 * bare origin oIDE really pushed to. Every call is kept in `calls`.
 */
class FakeForge {
  readonly calls: string[][] = [];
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
  /** GitHub merges the PR (CI and the required review passed): the base moves to the PR head. */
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
      if (args.includes('--disable-auto')) {
        delete pr.autoMerge;
        return ok();
      }
      // oIDE never merges itself: only `--auto`, pinned to a head.
      if (!args.includes('--auto')) return fail('fake forge: oIDE must never merge without --auto');
      const pinned = args[args.indexOf('--match-head-commit') + 1];
      if (pinned !== this.head(branch)) return fail('Head branch was modified. Review and try the merge again.');
      pr.autoMerge = (['squash', 'merge', 'rebase'].find((m) => args.includes(`--${m}`)) ?? 'merge') as string;
      return ok();
    }
    if (a === 'api') {
      const path = args.at(-1)!;
      // The base branch is protected: one required status check and one approving review.
      if (/\/branches\/[^/]+\/protection$/.test(path)) return ok(JSON.stringify({ required_status_checks: { contexts: ['ci'] }, required_pull_request_reviews: { required_approving_review_count: 1 } }));
      if (/\/rules\/branches\//.test(path)) return ok('[]');
    }
    return fail(`fake gh: unsupported command: ${args.join(' ')}`);
  };
}

/**
 * A trusted project with a bare origin, `.oide/checks.json` (accepted by the person) and
 * `.oide/permissions.json` allowing the two commands fake-claude runs (so Autopilot agents never wait
 * for a permission: nobody clicks), the fake forge, and Autopilot's clock under the test's control.
 */
async function line(opts: { checks?: unknown[]; reviewer?: boolean } = {}) {
  const repo = makeRepo();
  const bare = tempDir('oide-int-origin-');
  dirs.push(repo, bare);
  mkdirSync(join(repo, '.oide'), { recursive: true });
  const checks = opts.checks ?? [];
  if (checks.length) writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks }, null, 2));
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
  const project = (await h.call('projects.open', { path: repo }))!;
  expect(project.trusted).toBe(true);
  if (checks.length) {
    const info = await h.call('checks.forProject', { projectId: project.id });
    await h.call('checks.accept', { projectId: project.id, hash: info.hash });
  }
  await h.call('settings.update', {
    patch: {
      // Bypass allowed and the default: Autopilot still starts in Auto (never Bypass).
      claude: { allowBypass: true, defaultMode: 'bypassPermissions' },
      agents: {
        maxRunning: 1,
        // Triage before dispatch (ADR 0057, on by default) is off: an approved card starts without a triage agent's verdict.
        autopilot: { triage: false },
        verification: { checks: true, reviewer: opts.reviewer ?? false, maxRounds: 3 },
        landing: { mode: { [project.id]: 'pull_request' }, autoMerge: { [project.id]: { on: true, method: 'squash', withoutRequiredChecks: false } } },
      },
    },
  });
  const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: project.id, location: 'app-data' });
  return { h, repo, bare, forge, clock, project, board };
}

const autopilotAgents = async (h: Harness): Promise<AgentSummary[]> => (await h.call('agents.list', undefined)).filter((a) => a.autopilot);
const live = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);
const until = (h: Harness, id: string, ok: (s: AgentSummary) => boolean, what: string, ms = 45_000) =>
  waitFor(async () => {
    const s = await live(h, id);
    return s && ok(s) && s;
  }, what, ms);
const boardOf = async (h: Harness, id: string): Promise<KanbanBoard> => (await h.services.artifacts.readBoard(id)).board;
const columnOf = (b: KanbanBoard, cardId: string) => b.columns.find((c) => c.id === b.cards.find((x) => x.id === cardId)?.column)?.name;
const cardOf = (b: KanbanBoard, cardId: string) => b.cards.find((c) => c.id === cardId)!;
const approvals = async (h: Harness, boardId: string) => (await h.call('artifacts.boardApprovals', { id: boardId })).cards;
const holding = async (h: Harness, boardId: string) => (await h.call('autopilot.status', { boardId })).boards.find((b) => b.boardId === boardId)!;
const kinds = (h: Harness, id: string) => h.services.store.flow.forAgent(id).map((e) => e.kind);
const userTexts = async (h: Harness, id: string) =>
  (await h.call('agents.events', { agentId: id, limit: 5000 })).filter((e): e is Extract<AgentEvent, { type: 'user-text' }> => e.type === 'user-text');
/** Let Autopilot's clock pass the one-minute pace and evaluate. */
async function nextMinute(h: Harness, clock: { now: number }) {
  clock.now += 61_000;
  await h.services.autopilot.evaluate();
}
/** The gate states an agent went through, from the summaries sent to the renderer (repeats collapsed). */
function gateStates(h: Harness, id: string): string[] {
  const out: string[] = [];
  for (const s of h.eventsOf('agents.summary')) {
    if (s.id !== id) continue;
    const v = s.verification;
    const st = v ? (v.state === 'fixing' ? `fixing:${v.fixing}` : v.state) : 'none';
    if (out.at(-1) !== st) out.push(st);
  }
  return out;
}

/**
 * The whole line's limit. It is one long run on purpose (every station, both rounds of fixes), mostly git and
 * child processes. Measured 2026-12-22 on a 32-CPU Windows computer with other agents working, each run with
 * its own temp folder: 25 s alone and 27-32 s in `pnpm test:stress --rounds 3 --hog 16`, but 58-95 s alone
 * (five runs in a row) while file work in %TEMP% was slow; 60 s was too little for a line that did finish.
 */
const LINE_BUDGET_MS = 120_000;

const STATIONS = ['approved', 'started', 'checks', 'reviewer', 'published', 'auto-merge', 'shipped', 'flow'] as const;

describe('the Autopilot line, end to end (main services, fake-claude, fake gh)', () => {
  it('an approved card goes to Shipped through every station with no click', async () => {
    const t0 = Date.now();
    // Two seconds short of the test's limit: a stalled wait throws with its station's name first.
    deadline = t0 + LINE_BUDGET_MS - 2_000;
    const passed: string[] = [];
    const station = (s: (typeof STATIONS)[number]) => passed.push(s);
    const { h, bare, forge, clock, project, board } = await line({ checks: [FIXED_CHECK], reviewer: true });

    // 1. A board with roles; a card with acceptance criteria, approved by the person (added into the queue).
    const before = await boardOf(h, board.id);
    expect(before.roles).toMatchObject({ queue: expect.any(String), inProgress: expect.any(String), inReview: expect.any(String) });
    const added = await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Add a feature', column: 'Approved', body: cardBody() }] });
    const cardId = added.results[0]!.cardId!;
    expect(added.approved).toEqual([cardId]);
    const approval = (await approvals(h, board.id))[cardId]!;
    expect(approval.state).toBe('approved');
    station('approved');

    // 2. Autopilot on, Max running 1: it starts with no click, in Auto, the approval spent, the card In progress.
    await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
    const started = await waitFor(async () => (await autopilotAgents(h))[0], 'the Autopilot agent');
    const id = started.id;
    expect(started.autopilot).toMatchObject({ boardId: board.id, cardId });
    expect(started.mode).toBe('auto');
    expect(started.workIn).toBe('worktree-from-main');
    await waitFor(async () => columnOf(await boardOf(h, board.id), cardId) === 'In progress', 'card In progress');
    expect(cardOf(await boardOf(h, board.id), cardId).agents).toEqual([id]);
    // Spent once: no approval left, and later evaluations start nothing more for it.
    expect((await approvals(h, board.id))[cardId]).toBeUndefined();
    await nextMinute(h, clock);
    expect((await autopilotAgents(h)).map((a) => a.id)).toEqual([id]);
    station('started');

    // 3 + 4 + 5 (gate): runs on its own; nobody answers anything on the way.
    const done = await until(h, id, (s) => ['verified', 'failed', 'needs-person'].includes(s.verification?.state ?? ''), 'the gate ends', LINE_BUDGET_MS - 10_000);
    expect(h.eventsOf('agents.summary').filter((s) => s.id === id && s.status === 'needs-permission')).toEqual([]);
    expect(done.mode).toBe('auto');

    // 3. The check failed the first time → one check-failure → the builder's fix → the checks pass.
    const failures = (await userTexts(h, id)).filter((e) => e.origin === 'oide' && e.text.startsWith('[Sent by oIDE] Checks failed'));
    expect(failures).toHaveLength(1);
    expect(failures[0]!.text).toContain('<failed-check name="fixed.txt exists" result="exit code 1">');
    expect(done.checksRun?.checks.map((c) => [c.id, c.status])).toEqual([['fixed', 'passed']]);
    expect(existsSync(join(done.worktreePath!, 'fixed.txt'))).toBe(true);
    station('checks');

    // 4. The reviewer left one criterion unmet → feedback (unmet criterion first) → the builder's fix → pass.
    const feedback = (await userTexts(h, id)).filter((e) => e.text.startsWith('Review feedback'));
    expect(feedback.map((e) => e.text)).toEqual(['Review feedback (1 unmet criterion, 0 comments)']);
    expect(existsSync(join(done.worktreePath!, 'review-fixed.txt'))).toBe(true);
    expect(done.reviewVerdict).toMatchObject({ result: 'pass', trigger: 'gate', criteria: CRITERIA.map((text) => ({ text, met: true })) });
    expect(gateStates(h, id)).toEqual(['none', 'checking', 'fixing:checks', 'checking', 'reviewing', 'fixing:review', 'checking', 'reviewing', 'verified']);
    station('reviewer');

    // 5. Verified → the card In review → the PR opened by oIDE, from exactly the verified work → the card's PR comment.
    expect(done.verification).toMatchObject({ state: 'verified', round: 2, checks: 'passed', reviewer: 'pass' });
    const fingerprint = done.verification!.fingerprint!;
    // The card follows the gate, not the submits: it moves to In review once, when the gate ends, the outcome first.
    const reviewed = await waitFor(async () => {
      const b = await boardOf(h, board.id);
      return columnOf(b, cardId) === 'In review' && b;
    }, 'the card In review');
    const reviewComments = cardOf(reviewed, cardId).comments.filter((c) => c.text.includes('Ready for review'));
    expect(reviewComments).toHaveLength(1);
    expect(reviewComments[0]).toMatchObject({ author: 'oide' });
    expect(reviewComments[0]!.text.startsWith("Verified · checks 1/1 · reviewer pass · after 2 rounds of fixes\n\nReady for review. The agent's summary:")).toBe(true);
    const opened = await until(h, id, (s) => s.pr?.openedBy === 'oide', 'the PR opened by oIDE');
    const prNumber = PR_BASE;
    expect(opened.pr).toMatchObject({ number: prNumber, url: forge.url(prNumber), openedBy: 'oide' });
    expect(forge.of(['pr', 'create'])).toHaveLength(1);
    expect(forge.of(['pr', 'create'])[0]).toEqual(expect.arrayContaining(['--head', done.branch!, '--base', 'main']));
    // The seam between verify and publish: the pushed head is the tree the gate verified.
    expect(git(bare, 'rev-parse', `refs/heads/${done.branch}^{tree}`)).toBe(fingerprint);
    const prComment = await waitFor(async () => cardOf(await boardOf(h, board.id), cardId).comments.find((c) => c.text.includes(`PR #${prNumber}`)), 'the PR comment on the card');
    expect(prComment).toMatchObject({ author: 'oide', text: `oIDE opened PR #${prNumber} after verification: ${forge.url(prNumber)}` });
    expect(h.eventsOf('notify').some((n) => n.agentId === id && n.message === `Opened PR #${prNumber} for Add a feature (verified)`)).toBe(true);
    station('published');

    // 6. Auto-merge on, protected base: asked once, for the verified head, never a plain merge.
    await h.services.git.prs.poll('manual');
    await waitFor(() => forge.of(['pr', 'merge']).length > 0, 'auto-merge asked');
    await h.services.git.prs.poll('manual');
    await h.services.git.prs.poll('manual');
    const head = forge.head(done.branch!)!;
    expect(forge.of(['pr', 'merge'])).toEqual([['pr', 'merge', String(prNumber), '--auto', '--squash', '--match-head-commit', head]]);
    expect(forge.of(['api']).some((c) => /\/branches\/main\/protection$/.test(c.at(-1)!))).toBe(true);
    await until(h, id, (s) => s.pr?.autoMerge?.on === true, 'auto-merge on');
    station('auto-merge');

    // 7. The forge merges → the agent is archived `merged` → the card is Shipped with "Merged (pull request #N)".
    const mergeCommit = forge.merge(done.branch!);
    await h.services.git.prs.poll('manual');
    await waitFor(async () => !(await live(h, id)), 'the agent leaves the Wall');
    expect(await h.call('agents.getArchived', { agentId: id })).toMatchObject({ archived: { reason: 'merged', mergeCommit }, pr: { number: prNumber, state: 'merged' } });
    const shipped = await waitFor(async () => {
      const b = await boardOf(h, board.id);
      return columnOf(b, cardId) === 'Shipped' && b;
    }, 'the card Shipped');
    expect(cardOf(shipped, cardId).comments.at(-1)).toMatchObject({ author: 'oide', text: `Merged (pull request #${prNumber})` });
    // oIDE's whole trail on the card: one review comment (the gate's end), the PR, the merge.
    expect(cardOf(shipped, cardId).comments.map((c) => [c.author, c.text.split('\n')[0]])).toEqual([
      ['oide', 'Verified · checks 1/1 · reviewer pass · after 2 rounds of fixes'],
      ['oide', `oIDE opened PR #${prNumber} after verification: ${forge.url(prNumber)}`],
      ['oide', `Merged (pull request #${prNumber})`],
    ]);
    station('shipped');

    // 8. The flow trail, lead time from the approval, first-pass yield 0 of 1 (two send-backs).
    await waitFor(() => kinds(h, id).includes('merged'), 'the merged flow event');
    const trail = h.services.store.flow.forAgent(id);
    // One `checks_done` per gate run that answered: two send-backs and the pass.
    // Waits timed in memory (`slot_wait`, `review_done`, `asked`) are written only from one second up, so how many
    // there are depends on the machine: checked apart, below.
    const timed = new Set(['slot_wait', 'review_done', 'asked']);
    expect(trail.filter((e) => !timed.has(e.kind)).map((e) => e.kind).sort()).toEqual(['card_approved', 'card_started', 'checks_done', 'checks_done', 'checks_done', 'gate_verified', 'merged', 'pr_opened', 'sent_back', 'sent_back', 'started', 'submitted', 'submitted', 'submitted'].sort());
    // One `sent_back` per delivered send-back, saying which step sent it: the checks (0), then the reviewer (1).
    expect(trail.filter((e) => e.kind === 'sent_back').map((e) => e.value)).toEqual([0, 1]);
    // At most one `review_done` per review the gate asked for (its two reviews), each a second or more.
    const reviews = trail.filter((e) => e.kind === 'review_done');
    expect(reviews.length).toBeLessThanOrEqual(2);
    for (const e of trail.filter((x) => timed.has(x.kind))) expect(e.value).toBeGreaterThanOrEqual(1_000);
    expect(trail.filter((e) => e.kind === 'card_approved')).toEqual([expect.objectContaining({ boardId: board.id, cardId, at: approval.at })]);
    expect(trail.find((e) => e.kind === 'gate_verified')!.value).toBe(2);
    // Each step after the one before it.
    const at = (k: string) => trail.find((e) => e.kind === k)!.at;
    expect(at('card_approved')).toBeLessThanOrEqual(at('started'));
    expect(at('started')).toBeLessThanOrEqual(at('gate_verified'));
    expect(at('gate_verified')).toBeLessThanOrEqual(at('pr_opened'));
    expect(at('pr_opened')).toBeLessThanOrEqual(at('merged'));
    const f = (await h.call('usage.stats', { range: '7d' })).flow!;
    expect(f).toMatchObject({ shipped: 1, gated: 1, firstPass: 0, rounds: [0, 0, 1, 0], outcome: { merged: 1, discarded: 0, closed: 0, open: 0 } });
    expect(f.leadMs).toMatchObject({ n: 1, fromApproval: 1 });
    expect(f.leadMs!.median).toBe(at('merged') - approval.at);
    expect(f.leadMs!.median).toBeLessThanOrEqual(Date.now() - t0);
    expect(f.projects).toEqual([expect.objectContaining({ projectId: project.id, shipped: 1, gated: 1, firstPass: 0 })]);
    expect(await h.call('usage.boardFlow', { id: board.id })).toEqual({ shipped: 1, medianLeadMs: at('merged') - approval.at, leadFrom: 'approval' });
    station('flow');

    expect(passed).toEqual([...STATIONS]);
    expect(h.emitErrors).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(LINE_BUDGET_MS);
  }, LINE_BUDGET_MS);

  it('a change to .github/workflows/ ends needs-person: no PR, no push, no auto-merge', async () => {
    const { h, bare, forge, board } = await line({ checks: [PASSING_CHECK] });
    const added = await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Add CI', column: 'Approved', body: cardBody('review-workflow') }] });
    const cardId = added.results[0]!.cardId!;
    await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
    const started = await waitFor(async () => (await autopilotAgents(h))[0], 'the Autopilot agent');
    const ended = await until(h, started.id, (s) => ['verified', 'failed', 'needs-person'].includes(s.verification?.state ?? ''), 'the gate ends');

    // Stops at the gate: every step passed, but a person has to read it.
    expect(ended.verification).toMatchObject({ state: 'needs-person', checks: 'passed' });
    expect(ended.needsPerson?.sample).toEqual(expect.arrayContaining([expect.objectContaining({ path: '.github/workflows/ci.yml', source: 'built-in' })]));
    await waitFor(() => kinds(h, started.id).includes('gate_needs_person'), 'the gate_needs_person flow event');
    await h.services.git.prs.poll('manual');
    await h.services.boardFollow.idle();

    // Nothing published: no PR, the branch never pushed, no merge asked; the card waits In review without a PR comment.
    expect(forge.of(['pr', 'create'])).toEqual([]);
    expect(forge.of(['pr', 'merge'])).toEqual([]);
    expect(git(bare, 'branch', '--list', ended.branch!)).toBe('');
    expect((await live(h, started.id))?.pr).toBeUndefined();
    const b = await waitFor(async () => {
      const x = await boardOf(h, board.id);
      return columnOf(x, cardId) === 'In review' && x;
    }, 'the card In review');
    expect(cardOf(b, cardId).comments.map((c) => c.text.split('\n')[0])).toEqual(['Needs a person: touches .github/workflows/ci.yml']);
    expect(kinds(h, started.id)).not.toContain('pr_opened');
    expect(kinds(h, started.id)).not.toContain('gate_verified');
    expect(h.emitErrors).toEqual([]);
  }, 60_000);

  it('a rate-limited account starts nothing: the card stays approved in the queue', async () => {
    const { h, clock, project, board } = await line();
    // Another agent on the same account hits the plan's limit.
    const [limited] = await h.call('agents.spawn', { projectId: project.id, title: 'Busy', goal: 'Hi [fake-scenario:rate-limit]', mode: 'auto', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
    await until(h, limited!.id, (s) => s.status === 'rate-limited', 'the account is rate-limited');

    const added = await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Add a feature', column: 'Approved', body: cardBody() }] });
    const cardId = added.results[0]!.cardId!;
    await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
    await nextMinute(h, clock);
    await nextMinute(h, clock);

    expect(await holding(h, board.id)).toMatchObject({ holding: 'rate_limited', next: cardId });
    expect(await autopilotAgents(h)).toEqual([]);
    // Stopped before the start: the approval is not spent, the card did not move, no flow event.
    expect((await approvals(h, board.id))[cardId]?.state).toBe('approved');
    const b = await boardOf(h, board.id);
    expect(columnOf(b, cardId)).toBe('Approved');
    expect(cardOf(b, cardId).agents).toEqual([]);
    expect(h.eventsOf('agents.summary').some((s) => s.autopilot)).toBe(false);
    expect(h.emitErrors).toEqual([]);
  }, 60_000);

  it('a second approved card waits for the slot (Max running 1), then starts once the first stops working', async () => {
    const { h, clock, board } = await line();
    const added = await h.call('artifacts.boardApply', {
      id: board.id,
      ops: [
        { op: 'add_card', title: 'First card', column: 'Approved', body: 'Write the file. [fake-scenario:review]' },
        { op: 'add_card', title: 'Second card', column: 'Approved', body: 'Write the file. [fake-scenario:review]' },
      ],
    });
    const [first, second] = added.results.map((r) => r.cardId!) as [string, string];
    await h.call('autopilot.setEnabled', { boardId: board.id, enabled: true });
    const a1 = await waitFor(async () => (await autopilotAgents(h))[0], 'the first Autopilot agent');
    expect(a1.autopilot?.cardId).toBe(first);

    // Stops at the slot while the first one works: its approval is kept, the card stays in the queue.
    expect(await holding(h, board.id)).toMatchObject({ holding: 'no_slot', next: second });
    expect((await approvals(h, board.id))[second]?.state).toBe('approved');
    expect(columnOf(await boardOf(h, board.id), second)).toBe('Approved');
    expect((await autopilotAgents(h)).length).toBe(1);

    // The first submits (no click: the project allows its commands) and stops working: the slot is free.
    await until(h, a1.id, (s) => s.status === 'ready-for-review', 'the first agent submits');
    await nextMinute(h, clock);
    const a2 = await waitFor(async () => (await autopilotAgents(h)).find((a) => a.autopilot?.cardId === second), 'the second Autopilot agent');
    expect(a2.id).not.toBe(a1.id);
    await waitFor(async () => columnOf(await boardOf(h, board.id), second) === 'In progress', 'the second card In progress');
    expect((await approvals(h, board.id))[second]).toBeUndefined();
    expect(h.emitErrors).toEqual([]);
  }, 60_000);
});

