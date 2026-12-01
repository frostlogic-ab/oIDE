import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentSummary } from '../../packages/protocol/src/index.js';
import { setConfirmOverride, type ConfirmOptions } from '../../apps/desktop/src/main/security/confirm.js';
import { checksHash } from '../../apps/desktop/src/main/services/checks.js';
import { cleanup, git, makeRepo, startHarness, waitFor, type Harness } from '../integration/harness.js';

/**
 * Measured checks (ADR 0033) run commands unattended with the user's rights. What an agent or a
 * compromised renderer must not be able to do:
 * - change what runs by editing `.oide/checks.json` in the agent's own worktree;
 * - run a list nobody accepted on this machine;
 * - accept a list other than the one a person was shown, or without the native confirmation;
 * - read files outside the output folder through `checks.output`.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  setConfirmOverride(null);
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

async function harness(): Promise<Harness> {
  // --fake-scenario extra flags are confirmed natively (SEC-07): accept. Tests override per step.
  const h = await startHarness({ confirm: 'accept' });
  open.push(h);
  dirs.push(h.userData);
  await h.call('settings.update', { patch: { claude: { extraFlags: '--fake-scenario review' } } });
  return h;
}

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };
const marker = (file: string) => `node -e "require('fs').writeFileSync('${file}','x')"`;
const MAIN_LIST = [{ id: 'mark', name: 'Mark', command: marker('A.txt'), timeoutSec: 60 }];
const AGENT_LIST = [{ id: 'mark', name: 'Mark', command: marker('B.txt'), timeoutSec: 60 }];

function repoWithChecks(checks: unknown[]): string {
  const repo = makeRepo();
  dirs.push(repo);
  mkdirSync(join(repo, '.oide'), { recursive: true });
  writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks }));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'checks');
  return repo;
}

async function agent(h: Harness, id: string): Promise<AgentSummary | undefined> {
  return (await h.call('agents.list', undefined)).find((a) => a.id === id);
}

async function submitted(h: Harness, projectId: string, title: string, beforeAllow?: (s: AgentSummary) => void): Promise<AgentSummary> {
  const [a] = await h.call('agents.spawn', { projectId, title, goal: 'Add feature.txt', mode: 'acceptEdits', strategy });
  return waitFor(async () => {
    const s = await agent(h, a!.id);
    if (s?.status === 'needs-permission' && s.pendingPermission) {
      beforeAllow?.(s);
      beforeAllow = undefined;
      await h.call('agents.answerPermission', { agentId: s.id, answer: { requestId: s.pendingPermission.requestId, behavior: 'allow' } }).catch(() => undefined);
      return false;
    }
    // The reducer shows ready-for-review as soon as submit_for_review is called, mid-turn; the
    // scenario's last text then flips it back to running until the result. Wait for the turn's end.
    return s?.status === 'ready-for-review' && s.lastMessage === 'Submitted for review.' && s;
  }, `${title} → ready-for-review (turn ended)`);
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('measured checks: what runs, and who decides', () => {
  it("editing .oide/checks.json in the agent's worktree never changes what runs", async () => {
    const repo = repoWithChecks(MAIN_LIST);
    const h = await harness();
    // Manual runs only (run on submit is covered in test/integration/measured-checks.test.ts).
    await h.call('settings.update', { patch: { agents: { verification: { checks: false } } } });
    h.allowOpen(repo);
    const project = (await h.call('projects.open', { path: repo }))!;
    await h.call('checks.accept', { projectId: project.id, hash: (await h.call('checks.forProject', { projectId: project.id })).hash });

    // The agent rewrites its own copy of the list while it works (before it submits)…
    const agentCopy = (s: AgentSummary) => writeFileSync(join(s.worktreePath!, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: AGENT_LIST }));
    const ready = await submitted(h, project.id, 'Sneaky', agentCopy);
    const wt = ready.worktreePath!;
    expect(readFileSync(join(wt, '.oide', 'checks.json'), 'utf8')).toContain('B.txt');
    // …yet the project's list (and what was accepted) is still the main checkout's.
    const info = await h.call('checks.forProject', { projectId: project.id });
    expect(info.checks.map((c) => c.command)).toEqual([MAIN_LIST[0]!.command]);
    expect(info.accepted).toBe(true);
    expect(info.hash).toBe(checksHash(MAIN_LIST));

    await h.call('checks.run', { agentId: ready.id });
    const done = await waitFor(async () => {
      const s = await agent(h, ready.id);
      return s?.checksRun?.state === 'done' && s;
    }, 'checks run done', 30_000);
    expect(done.checksRun!.checks).toMatchObject([{ id: 'mark', status: 'passed', exitCode: 0 }]);
    // The main checkout's command ran, in the worktree; the agent's never did (nor in the project).
    expect(existsSync(join(wt, 'A.txt'))).toBe(true);
    expect(existsSync(join(wt, 'B.txt'))).toBe(false);
    expect(existsSync(join(repo, 'A.txt'))).toBe(false);
    expect(existsSync(join(repo, 'B.txt'))).toBe(false);
  });

  it('an unaccepted list never runs: not on submit, and checks.run is forbidden', async () => {
    const repo = repoWithChecks(MAIN_LIST);
    const h = await harness();
    h.allowOpen(repo);
    const project = (await h.call('projects.open', { path: repo }))!;
    expect(project.trusted).toBe(true);
    expect((await h.call('checks.forProject', { projectId: project.id })).accepted).toBe(false);

    const ready = await submitted(h, project.id, 'Unaccepted');
    await pause(1500);
    expect(await h.fails('checks.run', { agentId: ready.id })).toBe('forbidden');
    await pause(300);
    expect((await agent(h, ready.id))?.checksRun).toBeUndefined();
    expect(existsSync(join(ready.worktreePath!, 'A.txt'))).toBe(false);
    expect(existsSync(join(repo, 'A.txt'))).toBe(false);
  });

  it('checks.accept refuses a stale hash (conflict) and a denied confirmation (forbidden)', async () => {
    const repo = repoWithChecks(MAIN_LIST);
    const h = await harness();
    h.allowOpen(repo);
    const project = (await h.call('projects.open', { path: repo }))!;
    const shown = await h.call('checks.forProject', { projectId: project.id });

    // The file changes after the person looked at it: their answer is about another list.
    writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: AGENT_LIST }));
    const asked: ConfirmOptions[] = [];
    setConfirmOverride((o) => (asked.push(o), true));
    expect(await h.fails('checks.accept', { projectId: project.id, hash: shown.hash })).toBe('conflict');
    expect(await h.fails('checks.accept', { projectId: project.id, hash: 'f'.repeat(64) })).toBe('conflict');
    expect(asked).toHaveLength(0);
    expect((await h.call('checks.forProject', { projectId: project.id })).accepted).toBe(false);
    expect(h.services.checks.acceptedHash(project.id)).toBeUndefined();
    // Not a sha256: rejected before main looks at it.
    expect(await h.fails('checks.accept', { projectId: project.id, hash: 'nope' })).toBe('invalid_input');

    // The current list, but the person says no in the native dialog.
    const current = await h.call('checks.forProject', { projectId: project.id });
    setConfirmOverride((o) => (asked.push(o), false));
    expect(await h.fails('checks.accept', { projectId: project.id, hash: current.hash })).toBe('forbidden');
    expect(asked).toHaveLength(1);
    // The dialog showed the command that would run.
    expect(`${asked[0]!.message}\n${asked[0]!.detail ?? ''}`).toContain('B.txt');
    expect((await h.call('checks.forProject', { projectId: project.id })).accepted).toBe(false);
    expect(h.services.checks.acceptedHash(project.id)).toBeUndefined();

    // checks.save of a new list with the dialog denied: nothing written, nothing accepted.
    const before = readFileSync(join(repo, '.oide', 'checks.json'), 'utf8');
    expect(await h.fails('checks.save', { projectId: project.id, checks: [{ id: 'x', name: 'X', command: marker('C.txt'), timeoutSec: 5 }] })).toBe('forbidden');
    expect(readFileSync(join(repo, '.oide', 'checks.json'), 'utf8')).toBe(before);
    expect(h.services.checks.acceptedHash(project.id)).toBeUndefined();

    // And accepted once the person says yes.
    setConfirmOverride(() => true);
    await h.call('checks.accept', { projectId: project.id, hash: current.hash });
    expect((await h.call('checks.forProject', { projectId: project.id })).accepted).toBe(true);
  });

  it('checks.output rejects a check id that is a path', async () => {
    const h = await harness();
    for (const checkId of ['../x', '..\\x', 'a/../../b', '../../../../etc/passwd', '.', '']) {
      expect(await h.fails('checks.output', { agentId: 'agt-1', checkId })).toBe('invalid_input');
    }
    // A plain id gets past validation (and the agent is unknown).
    expect(await h.fails('checks.output', { agentId: 'agt-1', checkId: 'ok' })).toBe('not_found');
  });
});
