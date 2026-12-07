import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { AGY_REPLAY, CODEX_REPLAY, FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * The status bar never cuts its right side: real Electron main + renderer with Claude Code (tools/fake-claude),
 * Antigravity and Codex (their replayers of real recordings) installed, Autopilot on for a board with a long
 * name and Landing on for the project. At 1280px the meters, the bell and every Pause sit inside the footer;
 * the three CLIs are one "3 CLIs" chip. Below 1100px of bar, Tokens today and "projects open" hide, and the
 * Agent CLIs popover still has the projects count.
 */

let ctx: LaunchedApp;
let repo: string;
type Invoke = (command: string, input: unknown) => Promise<unknown>;

const BOARD = 'A board whose name is long enough to need truncating in the status bar on a laptop screen';

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-status-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  // Landing merges only after the project's checks pass, so it needs some declared (and accepted below).
  mkdirSync(join(repo, '.oide'));
  writeFileSync(join(repo, '.oide', 'checks.json'), JSON.stringify({ version: 1, checks: [{ id: 'ok', name: 'Always passes', command: 'node -e "process.exit(0)"', timeoutSec: 60 }] }, null, 2));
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
  }
}

test('three CLIs, Autopilot and Landing on: at 1280px nothing is cut at the right; on a narrow bar Tokens today and projects open give way', async () => {
  const { page } = ctx;
  const invoke = invoker(page);
  const win = await ctx.app.browserWindow(page);
  await win.evaluate((w) => w.setContentSize(1280, 800));

  const project = (await invoke('projects.open', { path: repo })) as { id: string };
  const checks = (await invoke('checks.forProject', { projectId: project.id })) as { hash: string };
  await invoke('checks.accept', { projectId: project.id, hash: checks.hash });
  const board = (await invoke('artifacts.create', { title: BOARD, kind: 'board', projectId: project.id, location: 'app-data' })) as { id: string };
  await invoke('autopilot.setEnabled', { boardId: board.id, enabled: true });
  await invoke('settings.update', { patch: { agents: { landing: { mode: { [project.id]: 'merge_main' }, localMerge: { [project.id]: { push: false } } } } } });

  const footer = page.locator('footer').last();
  const clis = footer.getByRole('group', { name: 'Agent CLIs' });
  const autopilot = footer.getByRole('group', { name: 'Autopilot' });
  const landing = footer.getByRole('group', { name: 'Landing' });
  await expect(clis.getByTestId('cli-status')).toHaveText('3 CLIs', { timeout: 20_000 });
  await expect(page.getByText(/CLI connected/)).toHaveCount(0);
  await expect(autopilot.getByTestId('autopilot-status')).toContainText('Autopilot');
  await expect(landing.getByTestId('landing-status')).toContainText('Landing');

  const right = [
    footer.getByRole('group', { name: 'Usage' }),
    footer.getByRole('button', { name: /^Notifications/ }),
    autopilot.getByRole('button', { name: 'Pause Autopilot' }),
    landing.getByRole('button', { name: 'Pause landing' }),
  ];
  await expectInside(footer, [...right, clis.getByTestId('cli-status'), footer.getByTestId('status-projects')]);
  // Nothing overflows the bar at all.
  expect(await footer.evaluate((f) => f.scrollWidth <= f.clientWidth)).toBe(true);
  await shot('status-bar-1280');

  // A narrow bar: projects open (and Tokens today) hide, the Autopilot line truncates, the right side stays whole.
  await win.evaluate((w) => w.setContentSize(960, 800));
  await expect(footer.getByTestId('status-projects')).toBeHidden();
  await expect(footer.getByRole('button', { name: /^Tokens today/ })).toBeHidden();
  // (The Usage group is empty here: the fake CLI reports no plan meter, and Tokens today is hidden.)
  await expectInside(footer, right.slice(1));
  expect(await autopilot.getByTestId('autopilot-status').locator('.truncate').evaluate((s) => s.scrollWidth > s.clientWidth)).toBe(true);
  expect(await footer.evaluate((f) => f.scrollWidth <= f.clientWidth)).toBe(true);
  await shot('status-bar-960');

  // Pause still works on the narrow bar.
  await autopilot.getByRole('button', { name: 'Pause Autopilot' }).click();
  await expect(autopilot.getByRole('button', { name: 'Resume Autopilot' })).toBeVisible();
  await autopilot.getByRole('button', { name: 'Resume Autopilot' }).click();

  // The projects count is still reachable: the Agent CLIs popover lists it, with each CLI.
  await clis.getByTestId('cli-status').click();
  const pop = page.getByRole('dialog', { name: 'Agent CLIs' });
  await expect(pop.getByTestId('cli-row')).toHaveCount(3);
  await expect(pop.getByTestId('cli-popover-extras')).toContainText('1 project open');
  await page.keyboard.press('Escape');
  await expect(pop).toHaveCount(0);
});
