import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSummary } from '../../packages/protocol/src/index.js';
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

describe('reviewer agents (main services, fake-claude)', () => {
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
