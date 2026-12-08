import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, type LaunchedApp } from './app';

/**
 * Point and comment pins outlive a restart (screen-artifacts.md › Point and comment): a comment pinned
 * on a design's preview and not sent is still in the Feedback tray after oIDE quits and starts again
 * on the same profile (`ui_state` key `artifact-pins:<id>`).
 */
const profile = mkdtempSync(join(tmpdir(), 'oide-e2e-pins-'));
let ctx: LaunchedApp | undefined;
type Invoke = (command: string, input: unknown) => Promise<unknown>;

test.afterAll(async () => {
  await ctx?.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
});

async function restart(): Promise<LaunchedApp> {
  await ctx?.close();
  ctx = await launchApp({ OIDE_USER_DATA: profile });
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w) => w.setContentSize(1440, 900));
  await expect(ctx.page.getByRole('navigation', { name: 'Primary' })).toBeVisible({ timeout: 15_000 });
  return ctx;
}

async function openDesign(page: Page) {
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await nav.getByRole('link', { name: 'Artifacts' }).or(nav.getByRole('button', { name: 'Artifacts' })).first().click();
  await page.getByRole('button', { name: /E2E pinned page/ }).first().dblclick();
  return page.getByRole('region', { name: 'E2E pinned page (open)' });
}

test('an unsent comment pin is still there after restarting oIDE', async () => {
  let { page } = await restart();
  const id = await page.evaluate(async () => {
    const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
    const meta = (await oide.invoke('artifacts.create', { title: 'E2E pinned page', kind: 'design', location: 'app-data', content: '<!doctype html><html><body><main><h1>Pricing that scales</h1><p>Plans</p></main></body></html>' })) as { id: string };
    return meta.id;
  });
  let viewer = await openDesign(page);
  const frame = viewer.frameLocator('iframe');
  await expect(frame.getByRole('heading', { name: 'Pricing that scales' })).toBeVisible({ timeout: 20_000 });
  await viewer.getByRole('button', { name: 'Comment' }).click();
  await frame.getByRole('heading', { name: 'Pricing that scales' }).click();
  await page.getByLabel('What should change here?').fill('Tighter spacing under the heading.');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Send 1 to agent' })).toBeVisible();
  // Written to main's database before quitting.
  await expect
    .poll(async () =>
      page.evaluate(async (artifactId) => {
        const oide = (window as unknown as { oide: { invoke: Invoke } }).oide;
        return ((await oide.invoke('artifacts.pins', { id: artifactId })) as { pins: unknown[] }).pins.length;
      }, id),
    )
    .toBe(1);

  ({ page } = await restart());
  viewer = await openDesign(page);
  const tray = page.getByRole('region', { name: 'Feedback' });
  await expect(tray.getByText('Tighter spacing under the heading.')).toBeVisible({ timeout: 15_000 });
  await expect(tray.getByRole('button', { name: 'Send 1 to agent' })).toBeVisible();
  await expect(viewer).toBeVisible();
  await page.screenshot({ path: join(import.meta.dirname, '../test-results', 'artifact-pins-after-restart.png') });
});
