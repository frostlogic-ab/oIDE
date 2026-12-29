import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { forgetSetup, launchApp, type LaunchedApp } from './app';

let ctx: LaunchedApp;
let profile: string;

test.beforeAll(async () => {
  // Someone who used oIDE before setup existed: no Setup tab, so the first tip is the one on Settings.
  profile = mkdtempSync(join(tmpdir(), 'oide-e2e-tips-'));
  await (await launchApp({ OIDE_E2E_TIPS: '' }, { userData: profile })).close();
  forgetSetup(profile);
  // Opt in: every other e2e launch starts with the tips already seen (OIDE_E2E_TIPS=off).
  ctx = await launchApp({ OIDE_E2E_TIPS: '' }, { userData: profile });
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const tipsSeen = (page: Page = ctx.page) =>
  page.evaluate(async () => {
    const oide = (
      window as unknown as {
        oide: { invoke(c: string, i: unknown): Promise<{ ui: { tipsSeen: string[] } }> };
      }
    ).oide;
    return (await oide.invoke('settings.get', undefined)).ui.tipsSeen;
  });

test('someone who used oIDE before: the first tip points at Settings once; it is remembered and does not come back', async () => {
  const { page } = ctx;
  const tip = page.getByRole('dialog', { name: 'Make oIDE yours' });
  await expect(tip).toBeVisible({ timeout: 10_000 });
  await expect(tip).toContainText('Go to Settings to configure your coding CLI and customize oIDE.');
  expect(await tipsSeen()).toContain('settings.intro');
  await expect(page.getByTestId('setup-tab')).toHaveCount(0);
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

test('after setup was left, the first tip is on the Setup tab and never on Settings; × hides the tab for good', async () => {
  test.setTimeout(120_000);
  const userData = mkdtempSync(join(tmpdir(), 'oide-e2e-setup-tab-'));
  const consoleErrors: string[] = [];
  const settingsTip = (page: Page) => page.getByRole('dialog', { name: 'Make oIDE yours' });
  const setupTip = (page: Page) => page.getByRole('dialog', { name: 'Finish setup any time' });
  try {
    const first = await launchApp({ OIDE_E2E_TIPS: '', OIDE_E2E_SETUP: 'how' }, { userData });
    try {
      const { page } = first;
      await page.getByRole('button', { name: 'Skip setup' }).click();
      const tab = page.getByTestId('setup-tab');
      await expect(tab).toHaveText(/^Setup\d of 6 done$/);
      await expect(setupTip(page)).toBeVisible({ timeout: 10_000 });
      await expect(page.getByRole('dialog')).toHaveCount(1);
      expect(await tipsSeen(page)).toContain('setup.resume');
      await setupTip(page).getByRole('button', { name: 'Got it' }).click();
      // The command bar's tip follows this one too.
      const command = page.getByRole('dialog', { name: 'One box for everything' });
      await expect(command).toBeVisible({ timeout: 10_000 });
      await command.getByRole('button', { name: 'Got it' }).click();
      await tab.getByRole('button', { name: 'Hide setup from the status bar' }).click();
      await expect(tab).toHaveCount(0);
      await expect(page.getByText('Setup stays in Settings › Setup')).toBeVisible();
      await page.waitForTimeout(3000);
      await expect(settingsTip(page)).toHaveCount(0);
      expect(await tipsSeen(page)).not.toContain('settings.intro');
      consoleErrors.push(...first.consoleErrors);
    } finally {
      await first.close();
    }
    // oIDE started again on the same profile: no tab, and neither tip.
    const again = await launchApp({ OIDE_E2E_TIPS: '', OIDE_E2E_SETUP: '' }, { userData });
    try {
      const { page } = again;
      await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
      await page.waitForTimeout(3000);
      await expect(page.getByTestId('setup-tab')).toHaveCount(0);
      await expect(settingsTip(page)).toHaveCount(0);
      await expect(setupTip(page)).toHaveCount(0);
      consoleErrors.push(...again.consoleErrors);
    } finally {
      await again.close();
    }
  } finally {
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  expect(consoleErrors).toEqual([]);
});
