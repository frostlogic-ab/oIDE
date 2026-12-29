import { expect, test } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';
import { invoker } from './autopilot-setup';

/**
 * The orchestrator on a fresh profile, in the built app (wiki orchestrator.md › Its home): no project was ever opened, and
 * what the person types in its panel gets an answer. Its home is not a project: the window lists none.
 */

let ctx: LaunchedApp;

test.beforeAll(async () => {
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE });
  await (await ctx.app.browserWindow(ctx.page)).evaluate((w) => w.setContentSize(1280, 800));
});

test.afterAll(async () => {
  await ctx?.close();
});

test('typed to before there is a project, it answers', async () => {
  test.setTimeout(90_000);
  const { page } = ctx;
  const invoke = invoker(page);
  expect(await invoke('projects.list', undefined)).toEqual([]);

  await page.getByRole('button', { name: /^Orchestrator, / }).click();
  const panel = page.getByRole('dialog', { name: 'Orchestrator' });
  const box = panel.getByRole('textbox', { name: 'Message the orchestrator' });
  await box.fill('What can you do?');
  await box.press('Enter');

  const lines = panel.getByRole('list', { name: 'Orchestrator transcript' }).getByRole('listitem');
  await expect(lines.filter({ hasText: 'You: What can you do?' })).toHaveCount(1, { timeout: 30_000 });
  await expect(lines.filter({ hasText: 'Hello from fake-claude' })).toHaveCount(1, { timeout: 30_000 });
  await expect(panel.getByText('Add a project first')).toHaveCount(0);
  expect(await invoke('projects.list', undefined)).toEqual([]);
});
