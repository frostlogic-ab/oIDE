import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSummary } from '../../packages/protocol/src/index.js';
import { checksHash } from '../../apps/desktop/src/main/services/checks.js';
import { cleanup, git, makeRepo, startHarness, waitFor, type Harness } from './harness.js';

/**
 * Measured checks (ADR 0033, wiki verification.md) end to end in plain Node: a project's
 * `.oide/checks.json` runs in the agent's worktree once it submits for review, only for trusted
 * projects and only while the list is the one a person accepted on this machine.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

async function harness(opts: Parameters<typeof startHarness>[0] = {}): Promise<Harness> {
  // --fake-scenario extra flags (and checks.accept) are confirmed natively: accept.
  const h = await startHarness({ confirm: 'accept', ...opts });
  open.push(h);
  dirs.push(h.userData);
  await h.call('settings.update', { patch: { claude: { extraFlags: '--fake-scenario review' } } });
  return h;
}

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };

const CHECKS = [
  { id: 'ok', name: 'Passes', command: 'node -e "process.exit(0)"', timeoutSec: 60 },
  { id: 'boom', name: 'Fails', command: `node -e "console.log('boom'); process.exit(3)"`, timeoutSec: 60 },
];

/** A repo whose main checkout commits `.oide/checks.json` with `checks`. */
function repoWithChecks(checks: unknown[] = CHECKS): string {
  const repo = makeRepo();
  dirs.push(repo);
  mkdirSync(join(repo, '.oide'), { recursive: true });
  writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks }, null, 2));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'checks');
  return repo;
}

async function agent(h: Harness, id: string): Promise<AgentSummary | undefined> {
  return (await h.call('agents.list', undefined)).find((a) => a.id === id);
}

/** Spawn a `review` agent, allow its `npm test` prompt, and wait until it submitted for review. */
async function submitted(h: Harness, projectId: string, title: string): Promise<AgentSummary> {
  const [a] = await h.call('agents.spawn', { projectId, title, goal: 'Add feature.txt', mode: 'acceptEdits', strategy });
  return waitFor(async () => {
    const s = await agent(h, a!.id);
    if (s?.status === 'needs-permission' && s.pendingPermission) {
      await h.call('agents.answerPermission', { agentId: s.id, answer: { requestId: s.pendingPermission.requestId, behavior: 'allow' } }).catch(() => undefined);
      return false;
    }
    // The reducer shows ready-for-review as soon as submit_for_review is called, mid-turn; the
    // scenario's last text then flips it back to running until the result. Wait for the turn's end.
    return s?.status === 'ready-for-review' && s.lastMessage === 'Submitted for review.' && s;
  }, `${title} → ready-for-review (turn ended)`);
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A trusted project with the list accepted through IPC (native confirmation answered "accept"). */
async function acceptedProject(h: Harness, repo: string) {
  h.allowOpen(repo);
  const project = (await h.call('projects.open', { path: repo }))!;
  expect(project.trusted).toBe(true);
  const info = await h.call('checks.forProject', { projectId: project.id });
  expect(info).toMatchObject({ trusted: true, accepted: false, exists: true, errors: [] });
  expect(info.checks.map((c) => c.id)).toEqual(['ok', 'boom']);
  expect(info.hash).toBe(checksHash(info.checks));
  await h.call('checks.accept', { projectId: project.id, hash: info.hash });
  expect((await h.call('checks.forProject', { projectId: project.id })).accepted).toBe(true);
  return project;
}

const runFinished = (h: Harness, id: string, trigger: 'submit' | 'manual') =>
  waitFor(async () => {
    const s = await agent(h, id);
    return s?.checksRun?.trigger === trigger && (s.checksRun.state === 'done' || s.checksRun.state === 'cancelled') && s;
  }, `${trigger} checks run finished`, 30_000);

/** The result of CHECKS: the first passes, the second fails with exit code 3 and prints "boom". */
async function expectResult(h: Harness, s: AgentSummary): Promise<void> {
  const run = s.checksRun!;
  expect(run.state).toBe('done');
  expect(run.fingerprint).toBeTruthy();
  expect(run.finishedAt).toBeGreaterThanOrEqual(run.startedAt);
  expect(run.checks).toHaveLength(2);
  expect(run.checks[0]).toMatchObject({ id: 'ok', name: 'Passes', status: 'passed', exitCode: 0 });
  expect(run.checks[1]).toMatchObject({ id: 'boom', name: 'Fails', status: 'failed', exitCode: 3 });
  for (const c of run.checks) expect(typeof c.durationMs).toBe('number');
  const out = await h.call('checks.output', { agentId: s.id, checkId: 'boom' });
  expect(out.text).toContain('boom');
  expect(out.truncated).toBe(false);
  expect((await h.call('checks.output', { agentId: s.id, checkId: 'ok' })).text).not.toContain('boom');
}

describe('measured checks (plain Node, fake-claude)', () => {
  it('trusted + accepted: a manual run of the main checkout list in the worktree', async () => {
    const repo = repoWithChecks();
    const h = await harness();
    // Run on submit off: only the manual run below runs.
    await h.call('settings.update', { patch: { agents: { verification: { checks: false } } } });
    const project = await acceptedProject(h, repo);

    const ready = await submitted(h, project.id, 'Manual');
    await pause(500);
    expect((await agent(h, ready.id))?.checksRun).toBeUndefined();

    await h.call('checks.run', { agentId: ready.id });
    // A second click while it runs is refused.
    expect(await h.fails('checks.run', { agentId: ready.id })).toBe('conflict');
    await expectResult(h, await runFinished(h, ready.id, 'manual'));

    // Nothing changed in the worktree since the run; a new file is a change.
    expect(await h.call('checks.changed', { agentId: ready.id })).toEqual({ changed: false });
    writeFileSync(join(ready.worktreePath!, 'later.txt'), 'x');
    expect(await h.call('checks.changed', { agentId: ready.id })).toEqual({ changed: true });
  });

  it('trusted + accepted: runs on submit once the agent stops working, and completes', async () => {
    const repo = repoWithChecks();
    const h = await harness();
    const project = await acceptedProject(h, repo);
    const ready = await submitted(h, project.id, 'Checked');
    await expectResult(h, await runFinished(h, ready.id, 'submit'));
  });

  it('untrusted: no run on submit, even with the hash stored; checks.run is forbidden', async () => {
    const repo = repoWithChecks();
    const h = await harness({ trust: false });
    h.allowOpen(repo);
    const project = (await h.call('projects.open', { path: repo }))!;
    expect(project.trusted).toBe(false);

    const info = await h.call('checks.forProject', { projectId: project.id });
    expect(info).toMatchObject({ trusted: false, checks: [] });
    // Accepting is refused…
    expect(await h.fails('checks.accept', { projectId: project.id, hash: info.hash })).toBe('forbidden');
    // …and even a stored acceptance of the real list (as from an earlier, trusted session) runs nothing.
    h.services.store.ui.kv.set(`checks:accepted:${project.id}`, checksHash(CHECKS));

    const ready = await submitted(h, project.id, 'Untrusted');
    await pause(1500);
    expect((await agent(h, ready.id))?.checksRun).toBeUndefined();
    expect(h.services.checks.isRunning(ready.id)).toBe(false);
    expect(await h.fails('checks.run', { agentId: ready.id })).toBe('forbidden');
    expect((await agent(h, ready.id))?.checksRun).toBeUndefined();
  });

  it('list changed after accept: no run on submit; forProject says not accepted', async () => {
    const repo = repoWithChecks();
    const h = await harness();
    h.allowOpen(repo);
    const project = (await h.call('projects.open', { path: repo }))!;
    const info = await h.call('checks.forProject', { projectId: project.id });
    await h.call('checks.accept', { projectId: project.id, hash: info.hash });

    // The main checkout's list changes (a pull, an edit) after it was accepted.
    writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: [{ ...CHECKS[0]!, command: 'node -e "process.exit(1)"' }] }));
    const now = await h.call('checks.forProject', { projectId: project.id });
    expect(now.accepted).toBe(false);
    expect(now.hash).not.toBe(info.hash);

    const ready = await submitted(h, project.id, 'Stale');
    await pause(1500);
    expect((await agent(h, ready.id))?.checksRun).toBeUndefined();
    expect(await h.fails('checks.run', { agentId: ready.id })).toBe('forbidden');
    expect((await agent(h, ready.id))?.checksRun).toBeUndefined();
  });
});
