import { expect, test } from '@playwright/test';
import { launchApp, type LaunchedApp } from './app';

let ctx: LaunchedApp;

test.beforeAll(async () => {
  // Opt in: every other e2e launch starts with the tips already seen (OIDE_E2E_TIPS=off).
  ctx = await launchApp({ OIDE_E2E_TIPS: '' });
});

test.afterAll(async () => {
  await ctx?.close();
});

const tipsSeen = () =>
  ctx.page.evaluate(async () => {
    const oide = (
      window as unknown as {
        oide: { invoke(c: string, i: unknown): Promise<{ ui: { tipsSeen: string[] } }> };
      }
    ).oide;
    return (await oide.invoke('settings.get', undefined)).ui.tipsSeen;
  });

test('first launch points at Settings once; it is remembered and does not come back', async () => {
  const { page } = ctx;
  const tip = page.getByRole('dialog', { name: 'Make oIDE yours' });
  await expect(tip).toBeVisible({ timeout: 10_000 });
  await expect(tip).toContainText('Go to Settings to configure your coding CLI and customize oIDE.');
  expect(await tipsSeen()).toContain('settings.intro');
  await tip.getByRole('button', { name: 'Got it' }).click();
  await expect(tip).toBeHidden();

  // The next first-launch tip waits its turn, after a short pause: the command bar.
  const command = page.getByRole('dialog', { name: 'One box for everything' });
  await expect(command).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await command.getByRole('button', { name: 'Got it' }).click();
  await expect(command).toBeHidden();
  expect(await tipsSeen()).toContain('commandbar.intro');

  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
  await page.waitForTimeout(2500);
  await expect(page.getByRole('dialog', { name: 'Make oIDE yours' })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'One box for everything' })).toHaveCount(0);
});

test('the first minimized Spawn points at its dock tab; clicking the tab restores the draft and closes the tip', async () => {
  const { page } = ctx;
  await page.getByRole('button', { name: /Spawn an agent, jump/ }).click();
  await page.keyboard.type('Spawn');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Minimize', exact: true }).click();

  // The Spawn dialog's own tips may hold the turn for a moment; this one follows after the pause.
  const tip = page.getByRole('dialog', { name: 'Your draft is parked here' });
  await expect(tip).toBeVisible({ timeout: 10_000 });
  await expect(tip).toContainText('× discards the draft');
  expect(await tipsSeen()).toContain('spawn.minimized');

  await page.getByRole('button', { name: /^Restore Spawn an agent/ }).click();
  await expect(tip).toBeHidden();
  await expect(page.getByRole('button', { name: 'Minimize', exact: true })).toBeVisible();

  // Minimized again: the tip has been seen and stays away.
  await page.getByRole('button', { name: 'Minimize', exact: true }).click();
  await expect(page.getByTestId('spawn-dock-tab')).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(page.getByRole('dialog', { name: 'Your draft is parked here' })).toHaveCount(0);
});

test('no console errors', () => {
  expect(ctx.consoleErrors).toEqual([]);
});
