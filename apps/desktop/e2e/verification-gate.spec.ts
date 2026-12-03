import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * The verification gate (ADR 0036), as the user sees it: real Electron main + renderer with
 * tools/fake-claude. The project declares a check that fails until fixed.txt exists; the agent
 * submits, oIDE runs the check, sends the failure back as a message from oIDE, the fake agent writes
 * fixed.txt, commits and submits again (its fix-checks scenario), the check passes, and the Wall
 * tile shows "Verified". Nobody clicks anything between the spawn and the badge.
 */

let ctx: LaunchedApp;
let repo: string;

type Invoke = (command: string, input: unknown) => Promise<unknown>;
type Agent = { id: string; status: string; title: string; worktreePath?: string; pendingPermission?: { requestId: string }; verification?: { state: string; round: number } };

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/**
 * Passes once fixed.txt is in the worktree (where checks run). It passes on main (no feature.txt), so the
 * gate's base comparison finds the failure to be the branch's and sends it back.
 */
const CHECKS = {
  version: 1,
  checks: [
    {
      id: 'fixed',
      name: 'fixed.txt exists',
      command: `node -e "const fs = require('fs'); const ok = !fs.existsSync('feature.txt') || fs.existsSync('fixed.txt'); console.log(ok ? 'fixed.txt is there' : 'fixed.txt is missing'); process.exit(ok ? 0 : 1)"`,
      timeoutSec: 60,
    },
  ],
};

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-gate-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  mkdirSync(join(repo, '.oide'));
  writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify(CHECKS, null, 2));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  // OIDE_E2E_CONFIRM answers the native confirmation of checks.accept.
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo, OIDE_E2E_CONFIRM: 'accept' });
});

test.afterAll(async () => {
  await ctx?.close();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const invoker = (page: Page) => (command: string, input: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

async function agentOf(page: Page, id: string): Promise<Agent | undefined> {
  return ((await invoker(page)('agents.list', undefined)) as Agent[]).find((a) => a.id === id);
}

test('a failing check goes back to the agent, which fixes it; the tile shows Verified', async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const project = (await invoke('projects.open', { path: repo })) as { id: string; trusted: boolean };
  expect(project.trusted).toBe(true);
  // The project's checks run only once a person accepted this exact list on this machine.
  const info = (await invoke('checks.forProject', { projectId: project.id })) as { hash: string };
  await invoke('checks.accept', { projectId: project.id, hash: info.hash });

  const [agent] = (await invoke('agents.spawn', {
    projectId: project.id,
    title: 'Gated work',
    goal: 'Add feature.txt [fake-scenario:review]',
    mode: 'acceptEdits',
    strategy: { kind: 'single', lead: { model: 'sonnet' } },
  })) as Agent[];
  const id = agent!.id;

  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents' }).click();
  const tile = page.locator(`article[data-agent-id="${id}"]`);
  await expect(tile).toBeVisible();

  // Wait for the gate to end, allowing the agent's tool calls over IPC (the Wall's own prompt is
  // covered by agents.spec); the badge texts seen on the way are kept for the assertions below.
  const seen = new Set<string>();
  const answered = new Set<string>();
  await expect
    .poll(
      async () => {
        const badge = tile.getByTestId('verification-badge');
        if (await badge.count()) seen.add(((await badge.first().textContent()) ?? '').trim());
        const a = await agentOf(page, id);
        const p = a?.pendingPermission;
        if (a?.status === 'needs-permission' && p && !answered.has(p.requestId)) {
          answered.add(p.requestId);
          await invoke('agents.answerPermission', { agentId: id, answer: { requestId: p.requestId, behavior: 'allow' } }).catch(() => undefined);
        }
        return a?.verification?.state;
      },
      { timeout: 90_000, intervals: [100] },
    )
    .toBe('verified');

  // The tile says so, in the badge row.
  await expect(tile.getByTestId('verification-badge')).toHaveText('Verified');
  // Never "Gate failed" on the way; only the gate's own labels.
  expect([...seen].filter((s) => !['Checking', 'Fixing checks', 'Verified'].includes(s))).toEqual([]);

  // One send-back, marked as sent by oIDE, and the fix is committed in the worktree.
  const events = (await invoke('agents.events', { agentId: id, limit: 5000 })) as Array<{ type: string; text?: string; origin?: string }>;
  const sent = events.filter((e) => e.type === 'user-text' && e.origin === 'oide');
  expect(sent).toHaveLength(1);
  expect(sent[0]?.text?.split('\n')[0]).toBe('[Sent by oIDE] Checks failed on your work: please fix them in your worktree.');
  expect(sent[0]?.text).toContain('fixed.txt is missing');
  const a = (await agentOf(page, id))!;
  expect(a.verification).toMatchObject({ state: 'verified', round: 1 });
  expect(readFileSync(join(a.worktreePath!, 'fixed.txt'), 'utf8')).toBe('fixed in round 1\n');
  // Nothing reached main on its own.
  expect(git('log', '--format=%s')).toBe('init');
});

test('no console errors', async () => {
  expect(ctx.consoleErrors.filter((m) => !/Content Security Policy/.test(m))).toEqual([]);
});
