import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentEvent, AgentSummary, AgentVerification } from '../../packages/protocol/src/index.js';
import { cleanup, git, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * The verification gate (ADR 0036, wiki verification.md) end to end in plain Node, through the real
 * IPC router and services with tools/fake-claude as every agent. A branch agent in its own worktree
 * of a trusted project submits for review (`review` scenario); oIDE runs the project's accepted
 * checks, sends failures back as a check-failure message (the agent's `fix-checks` turn writes
 * fixed.txt, commits and submits again), asks a reviewer when Settings turns it on (`reviewer-until-
 * fixed` fails until review-fixed.txt is on the branch; the builder's `fix-review` turn adds it), and
 * ends Verified, or failed after `maxRounds` send-backs. Nobody clicks anything on the way.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };

/**
 * Passes once fixed.txt is in the worktree (the check runs there); fails before, saying why. It passes on
 * main (no feature.txt), so the gate's base comparison finds the failure to be the branch's.
 */
const FIXED_CHECK = {
  id: 'fixed',
  name: 'fixed.txt exists',
  command: `node -e "const fs = require('fs'); const ok = !fs.existsSync('feature.txt') || fs.existsSync('fixed.txt'); console.log(ok ? 'fixed.txt is there' : 'fixed.txt is missing'); process.exit(ok ? 0 : 1)"`,
  timeoutSec: 60,
};
const PASSING_CHECK = { id: 'ok', name: 'Passes', command: 'node -e "process.exit(0)"', timeoutSec: 60 };
/** Fails on the branch whatever the agent does (feature.txt is there), passes on main. */
const BROKEN_CHECK = { id: 'broken', name: 'Always fails', command: `node -e "const bad = require('fs').existsSync('feature.txt'); if (bad) console.log('still broken'); process.exit(bad ? 1 : 0)"`, timeoutSec: 60 };
/** Fails everywhere, on main too: not the branch's failure. */
/**
 * Fails everywhere, on main too, with a real assertion: not the branch's failure. (This repo has no .oide/setup, so a
 * base failure counts as main's only when the output shows the code failing.)
 */
const MAIN_BROKEN_CHECK = { id: 'main-broken', name: 'Broken on main', command: `node -e "console.log('AssertionError: expected main to pass'); process.exit(1)"`, timeoutSec: 60 };
/** Fails on the branch, and on main only because a tool is missing there: the branch's failure, sent back. */
const TOOL_MISSING_ON_MAIN_CHECK = {
  id: 'tool',
  name: 'Needs a tool',
  command: `node -e "const fs = require('fs'); if (fs.existsSync('feature.txt')) { console.log('AssertionError: feature broke it'); process.exit(1) } console.log('sh: 1: vitest: not found'); process.exit(127)"`,
  timeoutSec: 60,
};
/** Fails, after long enough for a message to arrive while it runs. */
const SLOW_CHECK = { id: 'slow', name: 'Slow and failing', command: 'node -e "setTimeout(function () { process.exit(1) }, 4000)"', timeoutSec: 60 };

/** A repo whose main checkout commits `.oide/checks.json` with `checks`. */
function repoWithChecks(checks: unknown[]): string {
  const repo = makeRepo();
  dirs.push(repo);
  mkdirSync(join(repo, '.oide'), { recursive: true });
  writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks }, null, 2));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'checks');
  return repo;
}

/** A harness (native confirmations answered "accept") with the gate's settings, and the project open. */
async function setup(opts: { checks: unknown[]; verification?: { checks?: boolean; reviewer?: boolean; maxRounds?: number }; trust?: boolean; accept?: boolean }) {
  const h = await startHarness({ confirm: 'accept', trust: opts.trust ?? true });
  open.push(h);
  dirs.push(h.userData);
  if (opts.verification) await h.call('settings.update', { patch: { agents: { verification: opts.verification } } });
  const repo = repoWithChecks(opts.checks);
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  expect(project.trusted).toBe(opts.trust ?? true);
  if (opts.accept ?? true) {
    const info = await h.call('checks.forProject', { projectId: project.id });
    await h.call('checks.accept', { projectId: project.id, hash: info.hash });
    expect((await h.call('checks.forProject', { projectId: project.id })).accepted).toBe(true);
  }
  return { h, repo, project };
}

const live = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);

/** Wait until `ok`, allowing every tool call the agent asks for on the way (no other click). */
function until(h: Harness, id: string, ok: (s: AgentSummary) => boolean, what: string, ms = 60_000): Promise<AgentSummary> {
  return waitFor(
    async () => {
      const s = await live(h, id);
      if (s?.status === 'needs-permission' && s.pendingPermission) {
        await h.call('agents.answerPermission', { agentId: id, answer: { requestId: s.pendingPermission.requestId, behavior: 'allow' } }).catch(() => undefined);
        return false;
      }
      return s && ok(s) && s;
    },
    what,
    ms,
  );
}

async function spawn(h: Harness, projectId: string, goal: string, extra: { workIn?: 'project-folder' } = {}): Promise<string> {
  const [a] = await h.call('agents.spawn', { projectId, title: 'Gated work', goal, mode: 'acceptEdits', strategy, ...extra });
  return a!.id;
}

const userTexts = async (h: Harness, id: string) =>
  (await h.call('agents.events', { agentId: id, limit: 5000 })).filter((e): e is Extract<AgentEvent, { type: 'user-text' }> => e.type === 'user-text');

const checkFailures = async (h: Harness, id: string) => (await userTexts(h, id)).filter((e) => e.origin === 'oide' && e.text.startsWith('[Sent by oIDE] Checks failed'));

/** The gate states the agent went through, from the summaries sent to the renderer (repeats collapsed). */
function statesOf(h: Harness, id: string): Array<AgentVerification['state'] | 'none'> {
  const out: Array<AgentVerification['state'] | 'none'> = [];
  for (const s of h.eventsOf('agents.summary')) {
    if (s.id !== id) continue;
    const st = s.verification?.state ?? 'none';
    if (out.at(-1) !== st) out.push(st);
  }
  return out;
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the verification gate (main services, fake-claude)', () => {
  it('a failing check goes back to the agent, which fixes it and submits again: Verified, with no click', async () => {
    const { h, project } = await setup({ checks: [PASSING_CHECK, FIXED_CHECK] });
    const id = await spawn(h, project.id, 'Add feature.txt [fake-scenario:review]');

    const done = await until(h, id, (s) => s.verification?.state === 'verified', 'Verified');
    expect(done.status).toBe('ready-for-review');
    expect(done.verification).toMatchObject({ state: 'verified', round: 1, maxRounds: 3, checks: 'passed', reviewer: 'off' });
    expect(done.verification!.fingerprint).toBeTruthy();
    expect(done.verification!.finishedAt).toBeGreaterThanOrEqual(done.verification!.startedAt);
    expect(done.verification!.reason).toBeUndefined();
    // The last run (after the fix) passed both checks, in the worktree.
    expect(done.checksRun).toMatchObject({ trigger: 'submit', state: 'done' });
    expect(done.checksRun!.checks.map((c) => [c.id, c.status])).toEqual([
      ['ok', 'passed'],
      ['fixed', 'passed'],
    ]);
    expect(readFileSync(join(done.worktreePath!, 'fixed.txt'), 'utf8')).toBe('fixed in round 1\n');
    expect(git(done.worktreePath!, 'log', '-1', '--format=%s%n%b')).toContain('Fix the failing checks (round 1)');

    // Exactly one check-failure message, marked as sent by oIDE, naming only the failed check with its output.
    const sent = await checkFailures(h, id);
    expect(sent).toHaveLength(1);
    const msg = sent[0]!.text;
    expect(msg.split('\n')[0]).toBe('[Sent by oIDE] Checks failed on your work: please fix them in your worktree.');
    expect(msg).toContain('(round 1 of 3)');
    expect(msg).toContain('<failed-check name="fixed.txt exists" result="exit code 1">');
    expect(msg).toContain('fixed.txt is missing');
    expect(msg).not.toContain('name="Passes"');
    expect(msg).toMatch(/submit_for_review again/);
    expect(msg).toMatch(/Never skip, disable or delete a test or a check/);

    // On the way: checking → fixing (checks) → checking → verified.
    const states = statesOf(h, id);
    expect(states).toEqual(expect.arrayContaining(['checking', 'fixing', 'verified']));
    expect(states.indexOf('fixing')).toBeLessThan(states.lastIndexOf('checking'));
    expect(states.at(-1)).toBe('verified');
    expect(h.eventsOf('agents.summary').some((s) => s.id === id && s.verification?.state === 'fixing' && s.verification.fixing === 'checks' && s.verification.round === 1)).toBe(true);

    // "Ready for review" was held back until the gate ended, then said Verified once.
    const ready = h.eventsOf('notify').filter((n) => n.agentId === id && n.kind === 'ready-for-review');
    expect(ready.map((n) => n.message)).toEqual(['Gated work is ready for review · Verified']);
    // Still what was verified.
    expect(await h.call('verification.changed', { agentId: id })).toEqual({ changed: false });
    expect(h.emitErrors).toEqual([]);
  }, 120_000);

  it('reviewer on: its findings reach the builder as review feedback, the fix gets a new review that passes: Verified', async () => {
    const { h, project } = await setup({ checks: [PASSING_CHECK], verification: { reviewer: true } });
    // The transcript shows review feedback as "Review feedback (n comments)": what the agent got is in fake-claude's record.
    const record = join(h.userData, 'fake-claude-record.jsonl');
    await h.call('settings.update', { patch: { claude: { extraFlags: `--fake-record ${JSON.stringify(record)}` } } });
    const id = await spawn(h, project.id, 'Add feature.txt [fake-scenario:review] [fake-reviewer:reviewer-until-fixed]');

    const done = await until(h, id, (s) => s.verification?.state === 'verified' || s.verification?.state === 'failed', 'gate ended', 120_000);
    expect(done.verification).toMatchObject({ state: 'verified', round: 1, checks: 'passed', reviewer: 'pass' });
    // The second review, on the fixed work, passed.
    expect(done.reviewVerdict).toMatchObject({ result: 'pass', trigger: 'gate' });
    expect(existsSync(join(done.worktreePath!, 'review-fixed.txt'))).toBe(true);

    // The first review's findings went to the builder as review feedback, with oIDE's note.
    expect((await userTexts(h, id)).filter((e) => e.text.startsWith('Review feedback'))).toHaveLength(1);
    const stdin = readFileSync(record, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { stdin?: { message?: { content?: Array<{ type: string; text?: string }> } } })
      .flatMap((r) => r.stdin?.message?.content?.flatMap((b) => (b.type === 'text' && b.text ? [b.text] : [])) ?? []);
    const feedback = stdin.filter((t) => t.startsWith('Review feedback on your changes'));
    expect(feedback).toHaveLength(1);
    expect(feedback[0]).toContain('Reviewer (blocker): Add review-fixed.txt.');
    expect(feedback[0]).toContain('[Sent by oIDE] An independent reviewer found problems in your work (round 1 of 3).');
    expect(feedback[0]).toContain('review-fixed.txt is missing.');
    // No check failed, so no check-failure message.
    expect(await checkFailures(h, id)).toHaveLength(0);
    // The reviewer's comments were marked sent with the feedback.
    expect((await h.call('review.comments', { agentId: id })).every((c) => c.sent)).toBe(true);

    const states = statesOf(h, id);
    expect(states).toEqual(expect.arrayContaining(['checking', 'reviewing', 'fixing', 'verified']));
    expect(states.at(-1)).toBe('verified');
    expect(h.eventsOf('agents.summary').some((s) => s.id === id && s.verification?.state === 'fixing' && s.verification.fixing === 'review')).toBe(true);
    // Both reviewers were archived once their review ended.
    await waitFor(async () => (await h.call('agents.list', undefined)).every((a) => a.reviewOf === undefined), 'reviewers archived');
    expect(h.emitErrors).toEqual([]);
  }, 180_000);

  it('a review after a send-back starts from the earlier findings: round 2 quotes both of them and the diff since, as data', async () => {
    const { h, project } = await setup({ checks: [PASSING_CHECK], verification: { reviewer: true } });
    // Every CLI oIDE starts (the builder and both reviewers) records what it was sent.
    const record = join(h.userData, 'fake-claude-record.jsonl');
    await h.call('settings.update', { patch: { claude: { extraFlags: `--fake-record ${JSON.stringify(record)}` } } });
    const id = await spawn(h, project.id, 'Add feature.txt [fake-scenario:review] [fake-reviewer:reviewer-two-findings]');

    const done = await until(h, id, (s) => s.verification?.state === 'verified' || s.verification?.state === 'failed', 'gate ended', 120_000);
    expect(done.verification).toMatchObject({ state: 'verified', round: 1, reviewer: 'pass' });
    const firstCommit = h.eventsOf('agents.summary').find((s) => s.id === id && s.reviewVerdict?.result === 'fail')?.reviewVerdict?.commit;
    expect(firstCommit).toMatch(/^[0-9a-f]{40}$/);
    // The second review was a follow-up of the first, on a later commit.
    expect(done.reviewVerdict).toMatchObject({ result: 'pass', trigger: 'gate', followUp: { of: firstCommit, findings: 2 } });
    expect(done.reviewVerdict?.commit).not.toBe(firstCommit);

    const goals = readFileSync(record, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l) as { stdin?: { message?: { content?: Array<{ type: string; text?: string }> } } })
      .flatMap((r) => r.stdin?.message?.content?.flatMap((b) => (b.type === 'text' && b.text ? [b.text] : [])) ?? [])
      .filter((t) => t.startsWith('[Sent by oIDE] Review the work'));
    expect(goals).toHaveLength(2);
    // Round 1: a full review, as before.
    expect(goals[0]).not.toContain('The earlier review');
    // Round 2: both findings and the diff since the reviewed commit, each inside a <data> block, and the brief.
    const at = firstCommit!.slice(0, 12);
    const earlier = new RegExp(`<data label="The earlier review \\(commit ${at}\\)">\\n([\\s\\S]*?)\\n</data>`).exec(goals[1]!)?.[1];
    expect(earlier).toContain('- [major] feature.txt:1: The first line is wrong.');
    expect(earlier).toContain('- [blocker] Add review-fixed.txt.');
    const since = new RegExp(`<data label="The change since the earlier review \\(commit ${at} to the branch now\\)">\\n([\\s\\S]*?)\\n</data>`).exec(goals[1]!)?.[1];
    expect(since).toContain('review-fixed.txt');
    expect(since).not.toContain('b/feature.txt');
    expect(goals[1]).toContain('First check that each earlier finding is resolved, then read what changed since for new problems.');
    expect(h.emitErrors).toEqual([]);
  }, 180_000);

  it('the bound: a check that keeps failing is sent back maxRounds times, then the gate fails and sends nothing more', async () => {
    const { h, project } = await setup({ checks: [BROKEN_CHECK], verification: { maxRounds: 2 } });
    const id = await spawn(h, project.id, 'Add feature.txt [fake-scenario:review]');

    const done = await until(h, id, (s) => s.verification?.state === 'failed', 'gate failed', 120_000);
    expect(done.verification).toMatchObject({ state: 'failed', round: 2, maxRounds: 2, checks: 'failed', reason: 'The checks still fail after 2 rounds of fixes.' });
    const sent = await checkFailures(h, id);
    expect(sent.map((m) => /\(round (\d) of 2\)/.exec(m.text)?.[1])).toEqual(['1', '2']);
    expect(sent[0]!.text).toContain('still broken');
    // Over to the user, with a warning instead of "ready for review".
    expect(h.eventsOf('notify').filter((n) => n.agentId === id && n.kind === 'ready-for-review').map((n) => [n.level, n.message])).toEqual([
      ['warning', 'Gated work still fails its checks after 2 rounds. Over to you.'],
    ]);

    // Nothing more is sent, and the agent waits for the user.
    await pause(2000);
    expect(await checkFailures(h, id)).toHaveLength(2);
    const after = (await live(h, id))!;
    expect(after.status).toBe('ready-for-review');
    expect(after.verification?.state).toBe('failed');
  }, 180_000);

  it('a message from the user while the checks run takes over: the run stops, the gate state clears, nothing is sent back', async () => {
    const { h, project } = await setup({ checks: [SLOW_CHECK] });
    const id = await spawn(h, project.id, 'Add feature.txt [fake-scenario:review]');
    await until(h, id, (s) => s.verification?.state === 'checking', 'checking');

    await h.call('agents.send', { agentId: id, message: { kind: 'text', text: 'Actually, one more thing [fake-scenario:basic]' } });
    expect((await live(h, id))?.verification).toBeUndefined();
    // A follow-up that only reports back leaves the submitted work ready for review again.
    const idle = await until(h, id, (s) => s.status === 'ready-for-review' && (s.lastMessage ?? '').startsWith('Hello from fake-claude'), 'answered the user');
    expect(idle.verification).toBeUndefined();
    // Long enough for the slow check to have failed had it kept running.
    await pause(5000);
    expect(await checkFailures(h, id)).toHaveLength(0);
    expect((await live(h, id))?.verification).toBeUndefined();
    expect(h.services.verification.active(id)).toBe(false);
  }, 120_000);

  it("Cancel in Review while the gate's checks run hands the work over: no retry as if the machine cancelled them", async () => {
    const { h, project } = await setup({ checks: [SLOW_CHECK] });
    const id = await spawn(h, project.id, 'Add feature.txt [fake-scenario:review]');
    await until(h, id, (s) => s.verification?.state === 'checking' && s.checksRun?.state === 'running', 'checks running');

    await h.call('checks.cancel', { agentId: id });
    const s = await until(h, id, (a) => a.verification?.state === 'failed', 'handed over');
    expect(s.verification).toMatchObject({ round: 0, reason: 'The checks were cancelled in Review before they finished.' });
    expect(s.verification?.retry).toBeUndefined();
    expect(s.checksRun?.state).toBe('cancelled');
    expect(h.services.verification.active(id)).toBe(false);
    expect(await checkFailures(h, id)).toHaveLength(0);
  }, 120_000);

  it('does not apply to an untrusted project or a project-folder agent: they behave as before', async () => {
    // Untrusted: no checks run, no gate state, the usual "ready for review".
    const u = await setup({ checks: [FIXED_CHECK], trust: false, accept: false });
    const uid = await spawn(u.h, u.project.id, 'Add feature.txt [fake-scenario:review]');
    const ur = await until(u.h, uid, (s) => s.status === 'ready-for-review' && s.lastMessage === 'Submitted for review.', 'untrusted agent submitted');
    await pause(1500);
    expect((await live(u.h, uid))?.verification).toBeUndefined();
    expect(u.h.services.verification.applies(uid)).toBe(false);
    expect(await checkFailures(u.h, uid)).toHaveLength(0);
    const notices = u.h.eventsOf('notify').filter((n) => n.agentId === uid && n.kind === 'ready-for-review').map((n) => n.message);
    expect(notices.length).toBeGreaterThan(0);
    expect(new Set(notices)).toEqual(new Set([`${ur.title} is ready for review`]));

    // A project-folder agent of a trusted project with accepted checks that would fail.
    const t = await setup({ checks: [FIXED_CHECK] });
    const pid = await spawn(t.h, t.project.id, 'Add feature.txt [fake-scenario:review]', { workIn: 'project-folder' });
    await until(t.h, pid, (s) => s.status === 'ready-for-review' && s.lastMessage === 'Submitted for review.', 'project-folder agent submitted');
    await pause(1500);
    expect((await live(t.h, pid))?.verification).toBeUndefined();
    expect(t.h.services.verification.applies(pid)).toBe(false);
    expect(await checkFailures(t.h, pid)).toHaveLength(0);
    expect(existsSync(join(t.repo, 'fixed.txt'))).toBe(false);
  }, 120_000);

  it('a project without .oide/setup: a base that cannot run the tool says nothing, and the branch’s failure goes back', async () => {
    const { h, project } = await setup({ checks: [TOOL_MISSING_ON_MAIN_CHECK], verification: { maxRounds: 1 } });
    const id = await spawn(h, project.id, 'Add feature.txt [fake-scenario:review]');
    await until(h, id, (s) => s.verification?.state === 'fixing' || s.verification?.state === 'failed', 'sent back', 120_000);
    expect((await live(h, id))?.verification?.state).not.toBe('base-failing');
    expect(await checkFailures(h, id)).toHaveLength(1);
  }, 180_000);

  it('not caused by this branch: a check that fails on main too ends base-failing; nothing is sent and no round is used', async () => {
    const { h, project, repo } = await setup({ checks: [PASSING_CHECK, MAIN_BROKEN_CHECK] });
    const id = await spawn(h, project.id, 'Add feature.txt [fake-scenario:review]');

    const done = await until(h, id, (s) => s.verification?.state === 'base-failing', 'base-failing', 120_000);
    expect(done.verification).toMatchObject({ state: 'base-failing', round: 0, maxRounds: 3, checks: 'base-failing', base: { failing: ['Broken on main'] } });
    expect(done.verification!.base!.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(done.verification!.reason).toMatch(/^Main fails Broken on main too/);
    expect(await checkFailures(h, id)).toHaveLength(0);
    // One base run, in a throwaway worktree that is gone again.
    expect(h.services.verification.active(id)).toBe(false);
    expect(git(repo, 'worktree', 'list')).not.toContain('base-checks');
    // An in-app note, not a "needs you" warning.
    const notes = h.eventsOf('notify').filter((n) => n.agentId === id && /main fails|ready for review|Over to you/.test(n.message));
    expect(notes.map((n) => [n.level, n.message])).toEqual([['info', 'Gated work: main fails Broken on main too, so nothing went back to the agent. It waits for main.']]);
    await pause(1500);
    expect(await checkFailures(h, id)).toHaveLength(0);
  }, 180_000);
});
