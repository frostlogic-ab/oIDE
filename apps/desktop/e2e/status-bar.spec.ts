import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { AGY_REPLAY, CODEX_REPLAY, FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * The status bar never cuts its right side: real Electron main + renderer with Claude Code (tools/fake-claude),
 * Antigravity and Codex (their replayers of real recordings) installed and signed in, and the bar as full as it
 * gets, every state reached the way a person would:
 * - a plan meter (a fake-claude agent reports its weekly window) and "Rate limited" (another hits the limit);
 * - Autopilot holding because main fails a check: the project's check fails on main, an agent whose branch fails
 *   it too is "not caused by this branch" (`base-failing`), which records main as failing, and the board has an
 *   approved card;
 * - Landing running: a Verified agent, main moved since it started, so the queue merges main in and runs the
 *   check again ("checking"); on that merged tree the check takes its time, so the step stays on screen.
 * At 1280px the plan meter, Rate limited, the bell and every Pause lie inside the footer, and the three CLIs are one
 * "3 CLIs" chip. On a narrow bar, Tokens today and "projects open" hide, Autopilot and Landing truncate, and the
 * Agent CLIs popover still has the projects count.
 */

let ctx: LaunchedApp;
let repo: string;
type Invoke = (command: string, input: unknown) => Promise<unknown>;
type Agent = { id: string; status: string; worktreePath?: string; pendingPermission?: { requestId: string }; verification?: { state: string } };

const CHECK_NAME = 'Feature works';
/**
 * Fails without feature.txt (main, and the branch that never adds it), with an `AssertionError` so the base comparison
 * reads it as the code's failure (not a missing setup); passes with it, at once in the agent's own
 * worktree, and after 110 s once main's moved.txt is merged in too (Landing's "checking" step stays on screen).
 */
const CHECKS = {
  version: 1,
  checks: [
    {
      id: 'feature',
      name: CHECK_NAME,
      command: `node -e "const fs = require('fs'); if (!fs.existsSync('feature.txt')) { console.log('AssertionError: feature.txt is missing'); process.exit(1); } setTimeout(() => process.exit(0), fs.existsSync('moved.txt') ? 110000 : 0)"`,
      timeoutSec: 150,
    },
  ],
};
/** The fake agents' Bash calls (`npm test`, and commit-work's `git add … && git commit …`) are allowed by the project. */
const PERMISSIONS = { version: 1, allow: ['Bash(npm test)', 'Bash(git add:*)'] };

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-status-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  mkdirSync(join(repo, '.oide'));
  writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify(CHECKS, null, 2));
  writeFileSync(join(repo, '.oide', 'permissions.json'), JSON.stringify(PERMISSIONS, null, 2));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  ctx = await launchApp({
    OIDE_CLAUDE_PATH: FAKE_CLAUDE,
    OIDE_AGY_PATH: AGY_REPLAY,
    OIDE_CODEX_PATH: CODEX_REPLAY,
    OIDE_E2E_TRUST: 'trust',
    OIDE_E2E_OPEN_PATHS: repo,
    OIDE_E2E_CONFIRM: 'accept',
  });
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const invoker = (page: Page) => (command: string, input: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

const shot = async (name: string) => {
  if (process.env.OIDE_E2E_SHOTS) await ctx.page.locator('footer').last().screenshot({ path: join(process.env.OIDE_E2E_SHOTS, `${name}.png`) });
};

/** Every item lies fully inside the footer (no pixel past its right or left edge). */
async function expectInside(footer: Locator, items: Locator[]) {
  const f = (await footer.boundingBox())!;
  for (const item of items) {
    await expect(item).toBeVisible();
    const b = (await item.boundingBox())!;
    expect(b.x, `${item} starts inside the status bar`).toBeGreaterThanOrEqual(f.x - 0.5);
    expect(b.x + b.width, `${item} ends inside the status bar`).toBeLessThanOrEqual(f.x + f.width + 0.5);
    expect(b.y, `${item} sits in the status bar`).toBeGreaterThanOrEqual(f.y - 0.5);
    expect(b.y + b.height, `${item} sits in the status bar`).toBeLessThanOrEqual(f.y + f.height + 0.5);
  }
}

test('a full bar (three CLIs, plan meter, Rate limited, Autopilot holding, Landing checking): at 1280px nothing is cut at the right; on a narrow bar the middle and Tokens today / projects open give way', async () => {
  test.setTimeout(180_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const win = await ctx.app.browserWindow(page);
  await win.evaluate((w) => w.setContentSize(1280, 800));

  // The project: checks accepted, Landing merges into main, oIDE does not start its own fixer for main.
  // Gate batches off (ADR 0050): stacked with the feature, the branch without it would pass, and main's failure never show.
  const project = (await invoke('projects.open', { path: repo })) as { id: string; name: string };
  const checks = (await invoke('checks.forProject', { projectId: project.id })) as { hash: string };
  await invoke('checks.accept', { projectId: project.id, hash: checks.hash });
  await invoke('settings.update', {
    patch: { agents: { maxRunning: 4, verification: { gateBatch: { [project.id]: 1 } }, autopilot: { fixMain: { [project.id]: false }, triage: false }, landing: { mode: { [project.id]: 'merge_main' }, localMerge: { [project.id]: { push: false } } } } },
  });

  const spawn = async (title: string, goal: string) =>
    ((await invoke('agents.spawn', { projectId: project.id, title, goal, mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } } })) as Agent[])[0]!;
  // Landing's work: Verified on main as it was; main moves right after it started, so the queue merges main in.
  const feature = await spawn('Add the feature', 'Add feature.txt [fake-scenario:review]');
  // Main moves once its worktree exists (made from main as it was), long before its turn and gate end.
  await expect
    .poll(async () => ((await invoke('agents.list', undefined)) as Agent[]).find((a) => a.id === feature.id)?.worktreePath, { timeout: 30_000, intervals: [100] })
    .toBeTruthy();
  writeFileSync(join(repo, 'moved.txt'), 'main moved on\n');
  git('add', 'moved.txt');
  git('commit', '-q', '-m', 'main moves on');
  // Fails the check on its branch, and so does main: "not caused by this branch", main recorded as failing.
  const broken = await spawn('Leave main broken', 'Commit something else [fake-scenario:commit-work]');
  // Claude Code's plan meter (a weekly window); its rate limit comes last, since a limited account stops the gate.
  await spawn('Say hello', 'Say hello');

  // Answers any permission an agent still asks for (the project allows the expected ones).
  const answered = new Set<string>();
  const stateOf = async (id: string) => {
    const list = (await invoke('agents.list', undefined)) as Agent[];
    for (const a of list) {
      const p = a.pendingPermission;
      if (a.status === 'needs-permission' && p && !answered.has(p.requestId)) {
        answered.add(p.requestId);
        await invoke('agents.answerPermission', { agentId: a.id, answer: { requestId: p.requestId, behavior: 'allow' } }).catch(() => undefined);
      }
    }
    return list.find((a) => a.id === id)?.verification?.state;
  };
  await expect.poll(() => stateOf(broken.id), { timeout: 90_000, intervals: [250] }).toBe('base-failing');

  // Autopilot on for a board with an approved card: it holds, because main fails the check.
  const board = (await invoke('artifacts.create', { title: 'Backlog', kind: 'board', projectId: project.id, location: 'app-data' })) as { id: string };
  await invoke('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Next thing', column: 'Approved', body: 'Waits while main fails.' }] });
  await invoke('autopilot.setEnabled', { boardId: board.id, enabled: true });

  const footer = page.locator('footer').last();
  const clis = footer.getByRole('group', { name: 'Agent CLIs' });
  const autopilot = footer.getByRole('group', { name: 'Autopilot' });
  const landing = footer.getByRole('group', { name: 'Landing' });
  const usage = footer.getByRole('group', { name: 'Usage' });
  const planMeter = usage.getByRole('button', { name: /^(?!Codex).*plan usage \d+%/ });
  const rateLimited = usage.getByRole('button', { name: /^Rate limited · resets / });
  await expect(clis.getByTestId('cli-status')).toHaveText('3 CLIs', { timeout: 20_000 });
  await expect(page.getByText(/CLI connected/)).toHaveCount(0);
  await expect(autopilot.getByTestId('autopilot-status')).toHaveText(`Autopilot · ${project.name}: main fails ${CHECK_NAME}`, { timeout: 30_000 });
  await expect.poll(() => stateOf(feature.id), { timeout: 90_000, intervals: [250] }).toBe('checking');
  await expect(landing.getByTestId('landing-status')).toContainText('Landing: checking Add the feature with main merged in (since ', { timeout: 30_000 });
  await expect(planMeter).toBeVisible({ timeout: 30_000 });
  await spawn('Hit the limit', 'Go on [fake-scenario:rate-limit]');
  await expect(rateLimited).toBeVisible({ timeout: 30_000 });
  await expect(autopilot.getByTestId('autopilot-status')).toHaveText(`Autopilot · ${project.name}: main fails ${CHECK_NAME}`);
  await expect(landing.getByTestId('landing-status')).toContainText('Landing: checking Add the feature with main merged in (since ');

  // 1280px: the right side, every Pause and the CLI chip are whole, inside the footer, and nothing overflows.
  const bell = footer.getByRole('button', { name: /^Notifications/ });
  const pauses = [autopilot.getByRole('button', { name: 'Pause Autopilot' }), landing.getByRole('button', { name: 'Pause landing' })];
  await expectInside(footer, [planMeter, rateLimited, bell, ...pauses, clis.getByTestId('cli-status')]);
  expect(await footer.evaluate((f) => f.scrollWidth <= f.clientWidth)).toBe(true);
  await shot('status-bar-1280');

  // A narrow bar: projects open and Tokens today hide; Autopilot and Landing truncate; the right side stays whole.
  await win.evaluate((w) => w.setContentSize(900, 800));
  await expect(footer.getByTestId('status-projects')).toBeHidden();
  await expect(footer.getByRole('button', { name: /^Tokens today/ })).toBeHidden();
  await expectInside(footer, [planMeter, rateLimited, bell, ...pauses]);
  const truncated = (l: Locator) => l.evaluate((s) => s.scrollWidth > s.clientWidth);
  expect(await truncated(autopilot.getByTestId('autopilot-status').locator('.truncate'))).toBe(true);
  expect(await truncated(landing.getByTestId('landing-status'))).toBe(true);
  expect(await footer.evaluate((f) => f.scrollWidth <= f.clientWidth)).toBe(true);
  await shot('status-bar-900');

  // The full Autopilot line is in its tooltip on keyboard focus.
  await autopilot.getByTestId('autopilot-status').focus();
  await expect(page.getByRole('tooltip').filter({ hasText: `main fails ${CHECK_NAME}` })).toBeVisible();

  // Pause still works on the narrow bar.
  await pauses[0]!.click();
  await expect(autopilot.getByRole('button', { name: 'Resume Autopilot' })).toBeVisible();
  await autopilot.getByRole('button', { name: 'Resume Autopilot' }).click();
  await expect(pauses[0]!).toBeVisible();

  // The projects count is still reachable: the Agent CLIs popover lists it, with each CLI.
  await clis.getByTestId('cli-status').click();
  const pop = page.getByRole('dialog', { name: 'Agent CLIs' });
  await expect(pop.getByTestId('cli-row')).toHaveCount(3);
  await expect(pop.getByTestId('cli-popover-extras')).toContainText('1 project open');
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
});
