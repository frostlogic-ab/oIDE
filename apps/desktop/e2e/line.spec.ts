import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, openTiles, type LaunchedApp } from './app';

/**
 * The line (ADR 0067), what Agents opens on: agents at work are rows in the column of their step, two that ask for the
 * same command are allowed with one click and both carry on, a row opens Focus and Back returns to the line. The view
 * picked last is there after a restart.
 */

type Invoke = (command: string, input: unknown) => Promise<unknown>;

const root = mkdtempSync(join(tmpdir(), 'oide-e2e-line-'));
const repo = join(root, 'repo');
const userData = join(root, 'data');
let ctx: LaunchedApp;
let project: { id: string };

const launch = () => launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo, OIDE_E2E_CONFIRM: 'accept' }, { userData });
const invoke = (command: string, input: unknown) =>
  ctx.page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);
const spawn = (title: string, goal: string) => invoke('agents.spawn', { projectId: project.id, title, goal, mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
const view = (page: Page, name: string) => page.getByRole('radiogroup', { name: 'Show agents' }).getByRole('radio', { name });

test.beforeAll(async () => {
  for (const dir of [repo, userData]) mkdirSync(dir);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  ctx = await launch();
  await invoke('settings.update', { patch: { claude: { extraFlags: '--fake-scenario review' } } });
  project = (await invoke('projects.open', { path: repo })) as { id: string };
  await spawn('Coupon field', 'Add feature.txt and run the tests');
  await spawn('Order summary', 'Add feature.txt and run the tests');
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('Agents opens on the line: two agents that ask the same are allowed with one click, and a row opens Focus and leads back', async () => {
  const { page } = ctx;
  // Nobody picked a view: it is the line, and each agent is a row in the column of its step.
  await expect(view(page, 'Line')).toBeChecked();
  await expect(page.getByRole('heading', { level: 1, name: 'The line' })).toBeVisible();
  const column = (name: string) => page.getByRole('region', { name, exact: true });
  for (const title of ['Coupon field', 'Order summary']) await expect(column('Working').getByRole('button', { name: `${title}: Needs permission` })).toBeVisible({ timeout: 30_000 });
  // The rows do not show the request, so it is announced.
  const toasts = page.getByTestId('toasts');
  await expect(toasts.getByText(/^(Coupon field|Order summary) needs permission/)).toHaveCount(2);
  // Only now: three toasts fit, and the third can be the notice of a Linux without a keyring, at any moment after the start.
  await spawn('Say hello', 'Say hello [fake-scenario:basic]');
  await expect(column('Working').getByRole('button', { name: 'Say hello: Turn ended' })).toBeVisible({ timeout: 30_000 });

  // One card for both, and one click.
  const strip = page.getByRole('region', { name: 'What clears the most' });
  const card = strip.getByRole('listitem').filter({ hasText: '2 want npm test' });
  await expect(card).toContainText('Coupon field and Order summary carry on.');
  await card.getByRole('button', { name: 'Allow for both' }).click();
  await expect(card).toHaveCount(0);
  await expect(toasts.getByText(/needs permission/)).toHaveCount(0);

  // Both ran the command and submitted their work.
  for (const title of ['Coupon field', 'Order summary']) await expect(column('Finished').getByRole('button', { name: `${title}: Ready for review` })).toBeVisible({ timeout: 30_000 });
  const agents = (await invoke('agents.list', undefined)) as Array<{ title: string; status: string; review?: { checks: Array<{ name: string; status: string }> } }>;
  for (const title of ['Coupon field', 'Order summary']) {
    const agent = agents.find((a) => a.title === title)!;
    expect(agent.status, title).toBe('ready-for-review');
    expect(agent.review?.checks, title).toEqual([expect.objectContaining({ name: 'npm test', status: 'passed' })]);
  }

  // Focus and back.
  await column('Finished').getByRole('button', { name: /^Coupon field:/ }).click();
  await expect(page.getByRole('heading', { name: 'Coupon field' }).first()).toBeVisible();
  await expect(column('Finished')).toHaveCount(0);
  await page.getByRole('button', { name: /^The line/ }).click();
  await expect(column('Finished').getByRole('button', { name: /^Order summary:/ })).toBeVisible();
  await expect(view(page, 'Line')).toBeChecked();
});

test('the view picked last is there after a restart, and Archived is not', async () => {
  await openTiles(ctx.page);
  await view(ctx.page, 'Archived').click();
  await expect(view(ctx.page, 'Archived')).toBeChecked();
  expect(ctx.consoleErrors.filter((m) => !/Content Security Policy/.test(m))).toEqual([]);
  await ctx.close();
  ctx = await launch();
  await expect(view(ctx.page, 'Tiles')).toBeChecked({ timeout: 20_000 });
  await expect(ctx.page.getByRole('article', { name: 'Coupon field' })).toBeVisible({ timeout: 20_000 });
});

test('no console errors', () => {
  expect(ctx.consoleErrors.filter((m) => !/Content Security Policy/.test(m))).toEqual([]);
});
