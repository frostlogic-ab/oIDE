import { mkdtempSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { launchApp, type LaunchedApp } from './app';

/**
 * What's new after an update (docs/wiki/pages/whats-new.md): a fresh profile never sees it; a
 * profile whose last version is older sees the bundled changelog since then, once.
 */
const released = (JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version: string }).version;
const profile = mkdtempSync(join(tmpdir(), 'oide-e2e-whats-new-'));
let ctx: LaunchedApp | undefined;

test.afterAll(async () => {
  await ctx?.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
});

async function restart(): Promise<LaunchedApp> {
  await ctx?.close();
  ctx = await launchApp({ OIDE_USER_DATA: profile });
  await expect(ctx.page.getByRole('navigation', { name: 'Primary' })).toBeVisible({ timeout: 15_000 });
  return ctx;
}

test('a fresh install shows nothing; after an update the changelog shows once', async () => {
  const first = await restart();
  let { page } = first;
  await page.waitForTimeout(2500);
  await expect(page.getByTestId('whats-new')).toHaveCount(0);
  // Unpackaged builds report Electron's version here; packaged ones report oIDE's.
  const running = await first.app.evaluate(({ app: a }) => a.getVersion());
  await ctx?.close();
  ctx = undefined;

  // As if the previous run had been 0.9.0.
  const db = new DatabaseSync(join(profile, 'oide.db'));
  db.prepare(`UPDATE ui_state SET data = ? WHERE key = 'whats-new.last-version'`).run(JSON.stringify('0.9.0'));
  db.close();

  ({ page } = await restart());
  const dialog = page.getByRole('dialog', { name: `What’s new in oIDE ${running}` });
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(dialog).toContainText('Everything since 0.9.0');
  await expect(dialog.getByRole('region', { name: `Version ${released}` })).toBeVisible();
  await expect(dialog.getByRole('region', { name: 'Version 0.10.0' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Full changelog' })).toBeVisible();
  if (process.env.OIDE_E2E_SCREENSHOT) await page.screenshot({ path: process.env.OIDE_E2E_SCREENSHOT });
  await dialog.getByRole('button', { name: 'Got it' }).click();
  await expect(dialog).toBeHidden();

  ({ page } = await restart());
  await page.waitForTimeout(2500);
  await expect(page.getByTestId('whats-new')).toHaveCount(0);
});
