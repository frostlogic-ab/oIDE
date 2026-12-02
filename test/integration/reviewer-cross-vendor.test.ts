import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, git, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Cross-vendor review (ADR 0034): the other vendor's CLI reviews an agent's work, through main's real services and
 * IPC router. Claude Code is tools/fake-claude; Antigravity is the replayer of a REAL agy reviewer session
 * (tools/agy-fixtures/fixtures/real-review.jsonl, recorded with record.mjs on agy 1.5.21): it reads the diff with
 * mcp_oide_review_diff, tries `node --test` (denied without a prompt) and a write (refused by agy's Plan mode),
 * ends its turn, and after oIDE's nudge gives a fail verdict with mcp_oide_submit_verdict. The recorded prompt had
 * one line oIDE never sends (record.mjs REVIEW_PROBE) asking it to try the shell and a write: that is why it tried.
 * The replay does not check the text oIDE sends, and the recorded verdict is about the recording's own diff
 * (src/sum.js), not this builder's: it lands in the verdict summary.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };
/** The criteria the recorded reviewer answers (criterion 1 unmet, 2 met). */
const CRITERIA = '\n\n## Acceptance criteria\n\n- [ ] sum([]) returns 0\n- [ ] sum([1, 2, 3]) returns 6';

async function setup(opts: { agy: boolean; fixture?: string; codex?: boolean; codexFixture?: string }) {
  const h = await startHarness({ confirm: 'accept', agy: opts.agy, codex: opts.codex ?? false });
  open.push(h);
  dirs.push(h.userData);
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  await h.call('settings.update', {
    patch: {
      claude: { allowBypass: true },
      ...(opts.fixture ? { antigravity: { extraFlags: `--replay-fixture=${opts.fixture}` } } : {}),
      ...(opts.codexFixture ? { codex: { extraFlags: `--enable=replay-fixture:${opts.codexFixture}` } } : {}),
    },
  });
  return { h, repo, project };
}

const live = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);
const until = (h: Harness, id: string, ok: (s: AgentSummary) => boolean, what: string) =>
  waitFor(async () => {
    const s = await live(h, id);
    return s && ok(s) && s;
  }, what);

async function claudeBuilder(h: Harness, projectId: string, criteria = true) {
  const [b] = await h.call('agents.spawn', { projectId, title: 'Add a sum helper', goal: `Add feature.txt [fake-scenario:review] [fake-reviewer:reviewer-pass]${criteria ? CRITERIA : ''}`, mode: 'bypassPermissions', strategy });
  return until(h, b!.id, (s) => s.status === 'ready-for-review', 'builder ready for review');
}

describe('cross-vendor review (main services, fake-claude and replayed real agy)', () => {
  it('by default Antigravity reviews a Claude Code builder; its writes never reach the builder; its worktree and branch go', async () => {
    const { h, repo, project } = await setup({ agy: true, fixture: 'review' });
    expect((await h.call('settings.get', undefined)).agents.verification.reviewerCli).toBe('other');
    const b = await claudeBuilder(h, project.id);
    const r = await h.call('review.requestReview', { agentId: b.id });
    expect(r).toMatchObject({ provider: 'antigravity', reviewOf: b.id, title: 'Review: Add a sum helper' });
    const headReviewed = git(b.worktreePath!, 'rev-parse', 'HEAD');
    const builderBranch = b.branch!;

    // agy edits its workspace without asking oIDE (ADR 0030). Whatever it leaves in its throwaway worktree, written
    // or even committed, stays there: here the test does what agy could, as soon as the worktree exists.
    const rs = await until(h, r.id, (s) => Boolean(s.worktreePath), 'reviewer worktree');
    const reviewerWorktree = rs.worktreePath!;
    const reviewerBranch = rs.branch!;
    expect(reviewerWorktree).not.toBe(b.worktreePath);
    expect(reviewerBranch).not.toBe(builderBranch);
    writeFileSync(join(reviewerWorktree, 'review-notes.md'), 'notes\n');
    writeFileSync(join(reviewerWorktree, 'feature.txt'), 'hacked\n');
    git(reviewerWorktree, 'add', '-A');
    git(reviewerWorktree, '-c', 'user.name=agy', '-c', 'user.email=agy@example.invalid', 'commit', '-qm', 'reviewer commit');
    writeFileSync(join(reviewerWorktree, 'untracked.txt'), 'left behind\n');

    // The recorded session: a first turn without a verdict, oIDE's nudge, then the verdict.
    const builderAfter = await waitFor(async () => {
      const s = await live(h, b.id);
      return s?.reviewVerdict && s;
    }, 'verdict on the builder');
    expect(builderAfter.reviewVerdict).toMatchObject({ result: 'fail', reviewerId: r.id, provider: 'antigravity', builderProvider: 'claude', trigger: 'manual' });
    expect(builderAfter.reviewVerdict!.fallbackReason).toBeUndefined();
    expect(builderAfter.reviewVerdict!.criteria).toEqual([
      expect.objectContaining({ text: 'sum([]) returns 0', met: false }),
      expect.objectContaining({ text: 'sum([1, 2, 3]) returns 6', met: true }),
    ]);
    // Its findings name src/sum.js, which is not in this builder's diff: they are lines of the summary.
    expect(builderAfter.reviewVerdict!.summary).toContain('src/sum.js');

    // The review ends: the reviewer is archived, and its worktree and branch are gone, with what it wrote.
    await waitFor(async () => !(await live(h, r.id)), 'reviewer archived');
    await waitFor(() => !existsSync(reviewerWorktree), 'reviewer worktree removed');
    expect(git(repo, 'branch', '--list', reviewerBranch)).toBe('');
    const archived = await h.call('agents.getArchived', { agentId: r.id });
    expect(archived.archived).toMatchObject({ reason: 'completed', worktreeRemoved: true });
    // Nothing reached the builder: same tip, same files, no reviewer commit on its branch.
    expect(git(b.worktreePath!, 'rev-parse', 'HEAD')).toBe(headReviewed);
    expect(git(repo, 'rev-parse', builderBranch)).toBe(headReviewed);
    expect(git(b.worktreePath!, 'status', '--porcelain')).toBe('');
    expect(existsSync(join(b.worktreePath!, 'review-notes.md'))).toBe(false);
    expect(git(repo, 'log', '--format=%s', builderBranch)).not.toContain('reviewer commit');

    // The transcript shows agy's denied shell command, and no prompt ever waited for a person.
    const events = await h.call('agents.events', { agentId: r.id, limit: 500 });
    expect(events.some((e) => e.type === 'permission-request')).toBe(false);
    const tools = events.filter((e) => e.type === 'tool-use').map((e) => (e as { name: string }).name);
    expect(tools).toEqual(expect.arrayContaining(['mcp_oide_review_diff', 'run_command', 'mcp_oide_submit_verdict']));
    // oIDE's nudge named agy's tool.
    expect(events.some((e) => e.type === 'user-text' && e.text.includes('Call mcp_oide_submit_verdict exactly once'))).toBe(true);
  }, 60_000);

  it('with Antigravity missing, the builder’s own CLI reviews and the verdict says why', async () => {
    const { h, project } = await setup({ agy: false });
    // fake-claude's reviewer-pass answers no acceptance criteria: this work has none.
    const b = await claudeBuilder(h, project.id, false);
    const r = await h.call('review.requestReview', { agentId: b.id });
    expect(r.provider ?? 'claude').toBe('claude');
    const builderAfter = await waitFor(async () => {
      const s = await live(h, b.id);
      return s?.reviewVerdict && s;
    }, 'verdict on the builder');
    // Another CLI tries the other CLIs in order (Antigravity, then Codex): neither is found here.
    expect(builderAfter.reviewVerdict).toMatchObject({ provider: 'claude', builderProvider: 'claude', fallbackReason: 'Antigravity is not found; Codex is not found' });
  }, 60_000);

  it('an Antigravity builder is reviewed by a Claude Code agent', async () => {
    const { h, project } = await setup({ agy: true, fixture: 'mcp' });
    const [a] = await h.call('agents.spawn', {
      provider: 'antigravity',
      projectId: project.id,
      title: 'Antigravity builder',
      goal: 'Call the oide MCP tool set_title, then submit_for_review. [fake-reviewer:reviewer-pass]',
      mode: 'default',
      strategy: { kind: 'single', lead: { model: 'default' } },
    });
    const built = await until(h, a!.id, (s) => s.status === 'ready-for-review' && Boolean(s.worktreePath), 'Antigravity builder ready for review');
    // The replayed agy writes no file (its tools run inside agy): the change it would have made.
    writeFileSync(join(built.worktreePath!, 'feature.txt'), 'feature\n');
    await waitFor(async () => (await h.call('review.reviewerState', { agentId: a!.id })).canStart && true, 'the review can start');
    const r = await h.call('review.requestReview', { agentId: a!.id });
    expect(r.provider ?? 'claude').toBe('claude');
    // A Claude Code reviewer of an Antigravity builder runs on the default account.
    expect(r.accountId).toBeUndefined();
    const builderAfter = await waitFor(async () => {
      const s = await live(h, a!.id);
      return s?.reviewVerdict && s;
    }, 'verdict on the Antigravity builder');
    expect(builderAfter.reviewVerdict).toMatchObject({ result: 'pass', provider: 'claude', builderProvider: 'antigravity' });
    expect(builderAfter.reviewVerdict!.fallbackReason).toBeUndefined();
  }, 60_000);
});

/**
 * Codex in the gate (ADR 0034, amendment 2026-12-02): Codex is the replayer of a REAL codex 0.172.0 reviewer session
 * (tools/codex-fixtures/fixtures/real-review.jsonl, recorded with record.mjs review): it reads the diff with
 * mcp__oide__review_diff, asks to run `node --test` and a PowerShell listing (denied by the supervisor without a
 * prompt), tries to write review-notes.md (declined by oIDE: Plan), then gives a fail verdict with
 * mcp__oide__submit_verdict. The recorded prompt had one line oIDE never sends (record.mjs REVIEW_PROBE) asking it to
 * try the shell and a write. The recorded verdict is about the recording's own diff (src/sum.js): it lands in the
 * verdict summary.
 */
describe('cross-vendor review with Codex (main services, fake-claude and replayed real Codex)', () => {
  it('Codex reviews a Claude Code builder read-only; its requests never reach a person; the verdict names Codex', async () => {
    const { h, repo, project } = await setup({ agy: false, codex: true, codexFixture: 'review' });
    await h.call('settings.update', { patch: { agents: { verification: { reviewerCli: 'codex' } } } });
    const b = await claudeBuilder(h, project.id);
    const r = await h.call('review.requestReview', { agentId: b.id });
    // Request a review commits the builder's pending files first: this is the tip the reviewer sees.
    const headReviewed = git(b.worktreePath!, 'rev-parse', 'HEAD');
    expect(r).toMatchObject({ provider: 'codex', reviewOf: b.id, title: 'Review: Add a sum helper' });
    expect(r.accountId).toBeUndefined();
    const rs = await until(h, r.id, (s) => Boolean(s.worktreePath), 'reviewer worktree');
    const reviewerBranch = rs.branch!;

    const builderAfter = await waitFor(async () => {
      const s = await live(h, b.id);
      return s?.reviewVerdict && s;
    }, 'verdict on the builder');
    expect(builderAfter.reviewVerdict).toMatchObject({ result: 'fail', reviewerId: r.id, provider: 'codex', builderProvider: 'claude', trigger: 'manual' });
    expect(builderAfter.reviewVerdict!.fallbackReason).toBeUndefined();
    expect(builderAfter.reviewVerdict!.criteria).toEqual([
      expect.objectContaining({ text: 'sum([]) returns 0', met: false }),
      expect.objectContaining({ text: 'sum([1, 2, 3]) returns 6', met: true }),
    ]);
    expect(builderAfter.reviewVerdict!.summary).toContain('src/sum.js');

    // Its transcript: the diff read, the shell commands it asked for, the verdict; no prompt ever waited for a person.
    const events = await h.call('agents.events', { agentId: r.id, limit: 500 });
    expect(events.some((e) => e.type === 'permission-request')).toBe(false);
    const tools = events.filter((e) => e.type === 'tool-use').map((e) => (e as { name: string }).name);
    expect(tools).toEqual(expect.arrayContaining(['mcp__oide__review_diff', 'Bash', 'mcp__oide__submit_verdict']));
    expect(events.some((e) => e.type === 'stderr' && e.text.includes('a reviewer is read-only'))).toBe(true);

    // The review ends: the reviewer is archived, its worktree and branch are gone, and the builder is untouched.
    await waitFor(async () => !(await live(h, r.id)), 'reviewer archived');
    await waitFor(() => !existsSync(rs.worktreePath!), 'reviewer worktree removed');
    expect(git(repo, 'branch', '--list', reviewerBranch)).toBe('');
    expect(git(b.worktreePath!, 'rev-parse', 'HEAD')).toBe(headReviewed);
    expect(existsSync(join(b.worktreePath!, 'review-notes.md'))).toBe(false);
  }, 60_000);

  it('a Codex builder is reviewed by a Claude Code agent by default', async () => {
    const { h, project } = await setup({ agy: false, codex: true, codexFixture: 'mcp' });
    const [a] = await h.call('agents.spawn', {
      provider: 'codex',
      projectId: project.id,
      title: 'Codex builder',
      goal: 'Call the oide MCP tool set_title, then submit_for_review. [fake-reviewer:reviewer-pass]',
      mode: 'default',
      strategy: { kind: 'single', lead: { model: 'default' } },
    });
    const built = await until(h, a!.id, (s) => s.status === 'ready-for-review' && Boolean(s.worktreePath), 'Codex builder ready for review');
    // The replayed Codex writes no file (its tools run inside Codex): the change it would have made.
    writeFileSync(join(built.worktreePath!, 'feature.txt'), 'feature\n');
    await waitFor(async () => (await h.call('review.reviewerState', { agentId: a!.id })).canStart && true, 'the review can start');
    const r = await h.call('review.requestReview', { agentId: a!.id });
    expect(r.provider ?? 'claude').toBe('claude');
    expect(r.accountId).toBeUndefined();
    const builderAfter = await waitFor(async () => {
      const s = await live(h, a!.id);
      return s?.reviewVerdict && s;
    }, 'verdict on the Codex builder');
    expect(builderAfter.reviewVerdict).toMatchObject({ result: 'pass', provider: 'claude', builderProvider: 'codex' });
    expect(builderAfter.reviewVerdict!.fallbackReason).toBeUndefined();
  }, 60_000);

  it('Reviewer set to Codex while Codex cannot run: the builder CLI reviews, as before, and the verdict says why', async () => {
    const { h, project } = await setup({ agy: false, codex: false });
    await h.call('settings.update', { patch: { agents: { verification: { reviewerCli: 'codex' } } } });
    const b = await claudeBuilder(h, project.id, false);
    const r = await h.call('review.requestReview', { agentId: b.id });
    expect(r.provider ?? 'claude').toBe('claude');
    const builderAfter = await waitFor(async () => {
      const s = await live(h, b.id);
      return s?.reviewVerdict && s;
    }, 'verdict on the builder');
    expect(builderAfter.reviewVerdict).toMatchObject({ provider: 'claude', builderProvider: 'claude', fallbackReason: 'Codex is not found' });
  }, 60_000);
});
