import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { messageText, toStreamJson } from '../../packages/agent-core/src/messages.js';
import { goalForCard, type AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, git, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Reviewer agents (ADR 0034) through the real IPC router and services, with tools/fake-claude as both
 * agents: the builder runs `review` (writes feature.txt, submits), Request a review commits its pending
 * file and starts a reviewer on its branch that runs `reviewer-fail` (reads the diff over oIDE's MCP
 * server, tries to write, run and change an artifact, "passes" with a blocker, tries a second verdict).
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };

async function setup(opts: { trust?: boolean } = {}) {
  const h = await startHarness({ confirm: 'accept', trust: opts.trust ?? true });
  open.push(h);
  dirs.push(h.userData);
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  await h.call('settings.update', { patch: { claude: { allowBypass: true } } });
  return { h, repo, project };
}

const live = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);
const until = (h: Harness, id: string, ok: (s: AgentSummary) => boolean, what: string) =>
  waitFor(async () => {
    const s = await live(h, id);
    return s && ok(s) && s;
  }, what);

async function builder(h: Harness, projectId: string, reviewer: string) {
  const [b] = await h.call('agents.spawn', { projectId, title: 'Add a feature', goal: `Add feature.txt [fake-scenario:review] [fake-reviewer:${reviewer}]`, mode: 'bypassPermissions', strategy });
  return until(h, b!.id, (s) => s.status === 'ready-for-review', 'builder ready for review');
}

// Genuinely slow (wiki testing.md, "Load and flakes"): each test runs every main service and two or
// three fake CLIs (builder and reviewer), each with its own git worktree; 5-7 s on an idle machine and
// 3-4 times that while other agents and a second test run share it.
describe('reviewer agents (main services, fake-claude)', { timeout: 60_000 }, () => {
  it('Request a review: a read-only reviewer on its own worktree ends with a verdict, comments and a clean-up', async () => {
    const { h, repo, project } = await setup();
    const b = await builder(h, project.id, 'reviewer-fail');
    expect(await h.call('review.reviewerState', { agentId: b.id })).toEqual({ canStart: true });
    const headBefore = git(b.worktreePath!, 'rev-parse', 'HEAD');

    const r = await h.call('review.requestReview', { agentId: b.id });
    expect(r).toMatchObject({ title: 'Review: Add a feature', reviewOf: b.id, mode: 'default' });
    // The builder's pending file was committed first, so the branch holds everything Review shows.
    expect(git(b.worktreePath!, 'status', '--porcelain')).toBe('');
    const headReviewed = git(b.worktreePath!, 'rev-parse', 'HEAD');
    expect(headReviewed).not.toBe(headBefore);
    expect(await h.fails('review.requestReview', { agentId: b.id })).toBe('conflict');

    // The reviewer appears on the Wall, works in its own worktree of the builder's branch.
    const rs = await until(h, r.id, (s) => Boolean(s.worktreePath), 'reviewer worktree');
    expect(rs.worktreePath).not.toBe(b.worktreePath);
    const reviewerWorktree = rs.worktreePath!;
    const reviewerBranch = rs.branch!;

    const builderAfter = await waitFor(async () => {
      const s = await live(h, b.id);
      return s?.reviewVerdict && s;
    }, 'verdict on the builder');
    // A "pass" with a blocker is stored as fail.
    expect(builderAfter.reviewVerdict).toMatchObject({ result: 'fail', findings: 4, severities: { blocker: 1, major: 1, minor: 2 }, reviewerId: r.id, provider: 'claude', trigger: 'manual' });
    expect(builderAfter.reviewVerdict!.summary).toContain('Looks mostly fine.');
    expect(builderAfter.reviewVerdict!.summary).toContain('- [minor] The change also renames an unrelated variable.');
    expect(builderAfter.reviewVerdict!.summary).toContain('not/in/the/diff.ts');

    // Findings on the diff are review comments labelled as the reviewer's.
    const comments = await h.call('review.comments', { agentId: b.id });
    expect(comments.map((c) => [c.author, c.severity, c.path, c.line ?? null])).toEqual([
      ['reviewer', 'blocker', 'feature.txt', 1],
      ['reviewer', 'major', 'feature.txt', null],
    ]);
    expect(h.eventsOf('review.commentsChanged')).toContainEqual({ agentId: b.id });

    // The review ends: the reviewer is archived, its worktree and branch are gone, its transcript stays.
    await waitFor(async () => !(await live(h, r.id)), 'reviewer archived');
    await waitFor(() => !existsSync(reviewerWorktree), 'reviewer worktree removed');
    expect(git(repo, 'branch', '--list', reviewerBranch)).toBe('');
    const archived = await h.call('agents.getArchived', { agentId: r.id });
    expect(archived.archived).toMatchObject({ reason: 'completed', worktreeRemoved: true });
    const transcript = JSON.stringify(await h.call('agents.events', { agentId: r.id, limit: 500 }));
    // It could not write, run or change an artifact, and a second verdict was refused.
    expect(transcript).toContain('write: refused | bash: refused | artifacts_write: refused');
    expect(transcript).toContain('again: refused');
    // Nothing in the builder's worktree or branch changed.
    expect(readFileSync(join(b.worktreePath!, 'feature.txt'), 'utf8')).toBe('feature\n');
    expect(git(b.worktreePath!, 'rev-parse', 'HEAD')).toBe(headReviewed);

    // Unchanged work: no "Changed since this review" yet; a new review can start.
    expect(await h.call('review.reviewerState', { agentId: b.id })).toEqual({ canStart: true, changedSinceReview: false });

    // The findings go to the builder with the existing Send feedback.
    await h.call('review.sendFeedback', { agentId: b.id });
    const sent = await waitFor(async () => {
      const ev = await h.call('agents.events', { agentId: b.id, limit: 500 });
      return ev.find((e) => e.type === 'user-text' && e.text.startsWith('Review feedback'));
    }, 'feedback delivered');
    expect(sent).toBeDefined();
  });

  it('acceptance criteria: card → builder → reviewer answers each → verdict with criteria → unmet ones first in the feedback', async () => {
    const { h, project } = await setup();
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: project.id, location: 'app-data' });
    const criteria = ['feature.txt exists', 'It says feature', 'It ends with a newline', 'A test covers it'];
    const body = `Add feature.txt.\n\n## Acceptance criteria\n\n${criteria.map((c) => `- [ ] ${c}`).join('\n')}`;
    const added = await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Add a feature', body }] });
    const cardId = added.results[0]!.cardId!;
    const { board: kb } = await h.services.artifacts.readBoard(board.id);
    // The goal Start an agent gives (goalForCard), plus the fake CLI's scenario tags.
    const goal = `${goalForCard(kb, kb.cards.find((c) => c.id === cardId)!, { boardId: board.id, boardTitle: 'Backlog' })}\n\n[fake-scenario:review] [fake-reviewer:reviewer-criteria]`;
    expect(goal).toContain('The acceptance criteria above are how this work will be judged.');
    const [spawned] = await h.call('agents.spawn', { projectId: project.id, title: 'Add a feature', goal, mode: 'bypassPermissions', strategy });
    await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'link_agent', cardId, agentId: spawned!.id }] });
    const b = await until(h, spawned!.id, (s) => s.status === 'ready-for-review', 'builder ready for review');

    const r = await h.call('review.requestReview', { agentId: b.id });
    const builderAfter = await waitFor(async () => {
      const s = await live(h, b.id);
      return s?.reviewVerdict && s;
    }, 'verdict on the builder');
    // A "pass" with an unmet criterion is stored as fail, with the criteria text as reviewed.
    expect(builderAfter.reviewVerdict).toMatchObject({
      result: 'fail',
      criteria: [
        { text: 'feature.txt exists', met: true, note: 'Done in the change.' },
        { text: 'It says feature', met: true },
        { text: 'It ends with a newline', met: true },
        { text: 'A test covers it', met: false, note: 'No test covers it.' },
      ],
    });
    expect(builderAfter.reviewVerdict!.criteriaChanged).toBeUndefined();
    await waitFor(async () => !(await live(h, r.id)), 'reviewer archived');
    const transcript = JSON.stringify(await h.call('agents.events', { agentId: r.id, limit: 500 }));
    // The reviewer saw the 4 criteria, and a verdict with 3 answers was refused with the reason.
    expect(transcript).toContain('criteria: 4 | first: refused');
    expect(transcript).toContain('Answer criteria 1 to 4');
    expect(transcript).toContain('recorded as fail because it has an unmet acceptance criterion');

    // Send feedback: the unmet criterion and the reviewer's note are the first lines, sent once.
    const send = vi.spyOn(h.services.agents, 'send');
    await h.call('review.sendFeedback', { agentId: b.id });
    expect(send).toHaveBeenCalledWith(b.id, { kind: 'review-feedback', criteria: [{ index: 4, text: 'A test covers it', note: 'No test covers it.' }], comments: [] }, { byPerson: true });
    expect(messageText(toStreamJson(send.mock.calls[0]![1]))).toMatch(/^Acceptance criteria not met \(from the review\):\n- Criterion 4: A test covers it\n {2}Reviewer: No test covers it\./);
    await waitFor(async () => {
      const ev = await h.call('agents.events', { agentId: b.id, limit: 500 });
      return ev.find((e) => e.type === 'user-text' && e.text === 'Review feedback (1 unmet criterion, 0 comments)');
    }, 'feedback delivered');
    expect((await live(h, b.id))?.reviewVerdict?.criteriaSent).toBe(true);
    expect(await h.fails('review.sendFeedback', { agentId: b.id })).toBe('invalid_input');
  });

  it('the gate goes on at the verdict: a reviewer that keeps going 30 s delays nothing, and the builder gets its slot (Max running 1)', async () => {
    const { h, project } = await setup();
    await h.call('settings.update', { patch: { agents: { maxRunning: 1, verification: { checks: false, reviewer: true, maxRounds: 3 } } } });
    // Max running 1 is never exceeded, and the builder's fix turn waits for the reviewer's slot (queued).
    let over = 0;
    const statuses: Array<{ id: string; status: string }> = [];
    const off = h.services.agents.supervisor.on('summary', (s) => {
      statuses.push({ id: s.id, status: s.status });
      if (h.services.agents.supervisor.runningCount() > 1) over++;
    });
    const goal = 'Add feature.txt [fake-scenario:review] [fake-reviewer:reviewer-criteria] [fake-linger:30000]\n\n## Acceptance criteria\n\n- [ ] feature.txt exists\n- [ ] A test covers it';
    const [spawned] = await h.call('agents.spawn', { projectId: project.id, title: 'Add a feature', goal, mode: 'bypassPermissions', strategy });
    const b = spawned!;
    const first = await waitFor(async () => {
      const s = await live(h, b.id);
      return s?.reviewVerdict && s;
    }, 'the first verdict', 40_000);
    const verdictAt = Date.now();
    const r1 = first.reviewVerdict!.reviewerId;
    expect(first.reviewVerdict).toMatchObject({ result: 'fail', trigger: 'gate' });
    const r1Worktree = h.services.agents.supervisor.get(r1)?.worktreePath;
    // The send-back went out while the reviewer was still going on (it says its closing words 30 s later).
    await until(h, b.id, (s) => s.verification?.state === 'fixing' || s.verification?.state === 'verified', 'the gate left reviewing');
    expect(statuses.some((x) => x.id === b.id && x.status === 'queued')).toBe(true);
    // The reviewer is archived within seconds, its worktree deleted.
    await waitFor(async () => !(await live(h, r1)), 'the first reviewer archived', 15_000);
    expect(Date.now() - verdictAt).toBeLessThan(20_000);
    if (r1Worktree) await waitFor(() => !existsSync(r1Worktree), 'its worktree deleted', 15_000);
    // The fix turn (review-fixed.txt), then a second reviewer (all criteria met): Verified, long before either reviewer's 30 s.
    const done = await until(h, b.id, (s) => s.verification?.state === 'verified', 'Verified');
    expect(Date.now() - verdictAt).toBeLessThan(28_000);
    expect(done.reviewVerdict).toMatchObject({ result: 'pass' });
    expect(done.reviewVerdict!.reviewerId).not.toBe(r1);
    expect(done.verification?.reason ?? '').not.toMatch(/Review skipped/);
    expect(over).toBe(0);
    off();
  }, 60_000);

  it('a message to the builder while its review runs cancels the review', async () => {
    const { h, project } = await setup();
    const b = await builder(h, project.id, 'reviewer-silent');
    const r = await h.call('review.requestReview', { agentId: b.id });
    expect((await h.call('review.reviewerState', { agentId: b.id })).reviewerId).toBe(r.id);
    await h.call('agents.send', { agentId: b.id, message: { kind: 'text', text: 'One more thing [fake-scenario:basic]' } });
    await waitFor(async () => !(await live(h, r.id)), 'reviewer cancelled');
    expect((await live(h, b.id))?.reviewVerdict).toBeUndefined();
    expect((await h.call('agents.getArchived', { agentId: r.id })).archived?.reason).toBe('completed');
  });

  it('a reviewer that never gives a verdict is nudged once, then the review ends without one', async () => {
    const { h, project } = await setup();
    const b = await builder(h, project.id, 'reviewer-silent');
    const r = await h.call('review.requestReview', { agentId: b.id });
    await waitFor(async () => !(await live(h, r.id)), 'reviewer archived');
    const events = await h.call('agents.events', { agentId: r.id, limit: 500 });
    expect(events.filter((e) => e.type === 'user-text' && e.text.includes('without a verdict'))).toHaveLength(1);
    expect((await live(h, b.id))?.reviewVerdict).toBeUndefined();
    expect(h.eventsOf('notify').some((n) => n.message.includes('ended without a verdict'))).toBe(true);
  });

  it('refuses with the reason: a reviewer from Spawn, an untrusted project, a project-folder agent', async () => {
    const { h, project } = await setup();
    expect(await h.fails('agents.spawn', { projectId: project.id, title: 'x', goal: 'y', mode: 'default', strategy, reviewOf: 'agt-x' })).toBe('forbidden');
    const [pf] = await h.call('agents.spawn', { projectId: project.id, title: 'In place', goal: 'Say hi [fake-scenario:basic]', mode: 'default', workIn: 'project-folder', strategy });
    await until(h, pf!.id, (s) => s.status === 'has-question', 'project-folder agent idle');
    expect(await h.call('review.reviewerState', { agentId: pf!.id })).toMatchObject({ canStart: false, reason: expect.stringMatching(/project folder/) });
    expect(await h.fails('review.requestReview', { agentId: pf!.id })).toBe('conflict');

    const u = await setup({ trust: false });
    const [ub] = await u.h.call('agents.spawn', { projectId: u.project.id, title: 'Untrusted', goal: 'Say hi [fake-scenario:basic]', mode: 'default', strategy });
    await until(u.h, ub!.id, (s) => s.status === 'has-question', 'untrusted agent idle');
    expect(await u.h.call('review.reviewerState', { agentId: ub!.id })).toMatchObject({ canStart: false, reason: expect.stringMatching(/not trusted/) });
    expect(await u.h.fails('review.requestReview', { agentId: ub!.id })).toBe('conflict');
  });
});
