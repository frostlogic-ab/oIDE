import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { gitIn, invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { expectFingerSize, expectInReach, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Side panels as sheets on a phone (wiki phone.md), on Source control, whose right column is one: Close, Esc and the
 * browser's Back close it and leave nothing in the history, focus goes in and back, its content stays mounted when the
 * phone is turned; and at 1280px it is the panel it was. The built web server in a real browser.
 */

const PHONE = { width: 390, height: 844 };
const TURNED = { width: 844, height: 390 };
const AREA = 'sheets';

let repo: string;
let origin: string;

test.describe.configure({ timeout: 90_000 });

test.beforeAll(() => {
  repo = makeLineRepo('oide-e2e-sheets-');
  origin = mkdtempSync(join(tmpdir(), 'oide-e2e-sheets-origin-'));
  // A commit to push: the panel has a card with a button.
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  const git = gitIn(repo);
  git('remote', 'add', 'origin', origin);
  git('push', '-q', '-u', 'origin', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'not pushed');
});
test.afterAll(async () => {
  for (const dir of [repo, origin]) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

async function launch(phone: boolean): Promise<LaunchedWebApp> {
  const ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo }, { phone });
  const opened = invoker(ctx.page)('projects.open', {});
  await ctx.page.getByRole('button', { name: 'Select this folder' }).click();
  await ctx.page.getByRole('button', { name: 'Trust project' }).click();
  expect(await opened).toMatchObject({ trusted: true });
  await goToSourceControl(ctx.page);
  return ctx;
}

async function goToSourceControl(page: Page): Promise<void> {
  await primaryNav(page).getByRole('button', { name: 'Source control', exact: true }).click();
  await expect(card(page)).toHaveCount(1);
}

const heading = (page: Page) => page.getByRole('main').getByRole('heading', { level: 1 });
const opener = (page: Page) => page.getByRole('main').getByRole('button', { name: 'Needs you', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Needs you' });
const panel = (page: Page) => page.locator('[data-panel="scm.side"]');
const card = (page: Page) => panel(page).getByText(/has 1 unpushed commit/);
const steps = (page: Page) => page.evaluate(() => (history.state as { oideBackSteps?: number } | null)?.oideBackSteps ?? 0);
const box = async (l: Locator) => (await l.boundingBox())!;

async function openSheet(page: Page): Promise<void> {
  await opener(page).tap();
  await expect(sheet(page)).toBeVisible();
  await expect.poll(() => steps(page)).toBe(1);
}

/** Closed, still on the screen, the focus on the opener and the history as before. */
async function expectClosed(page: Page): Promise<void> {
  await expect(sheet(page)).toHaveCount(0);
  await expect(panel(page)).toBeHidden();
  await expect(heading(page)).toBeVisible();
  await expect(opener(page)).toBeFocused();
  await expect.poll(() => steps(page)).toBe(0);
}

test.describe('on a phone', () => {
  let ctx: LaunchedWebApp;
  let page: Page;

  test.beforeAll(async () => {
    ctx = await launch(true);
    page = ctx.page;
  });
  test.afterAll(() => ctx?.close());

  test('the panel opens as a sheet over the whole screen area, and pictures of both', async () => {
    const area = await box(page.locator('[data-screen="source-control"]'));
    await expect(panel(page)).toBeHidden();
    await expect(page.getByRole('separator')).toHaveCount(0);
    // Main has the whole width: its 360px minimum is lifted.
    expect(await box(page.getByRole('main'))).toMatchObject({ x: area.x, width: area.width });
    await expectFingerSize(opener(page));
    await phoneShot(page, AREA, 'source-control-closed');

    await openSheet(page);
    expect(await box(sheet(page))).toEqual(area);
    expect(area.x + area.width).toBe(PHONE.width);
    await expect(sheet(page).getByRole('heading', { name: 'Needs you', exact: true })).toBeInViewport({ ratio: 1 });
    const close = await box(sheet(page).getByRole('button', { name: 'Close' }));
    expect(Math.min(close.width, close.height)).toBeGreaterThanOrEqual(44);
    await expect(page.getByRole('separator')).toHaveCount(0);
    await expectInReach(sheet(page));
    await phoneShot(page, AREA, 'source-control-open');

    // Its own scrolling, under a title that stays.
    await page.setViewportSize({ width: 390, height: 260 });
    const scrolled = await sheet(page).evaluate((el) => {
      const body = el.lastElementChild!;
      body.scrollTop = body.scrollHeight;
      return body.scrollTop;
    });
    expect(scrolled).toBeGreaterThan(0);
    await expect(sheet(page).getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(PHONE);
    await sheet(page).getByRole('button', { name: 'Close' }).tap();
    await expectClosed(page);
  });

  test("Close, Esc and the browser's Back each close it; the next Back does what it does without a sheet", async () => {
    // An entry of ours below the app's, to see where Back goes.
    await page.evaluate(() => history.pushState({ below: true }, ''));
    await page.evaluate(() => history.pushState(null, ''));

    await openSheet(page);
    await expect(sheet(page)).toBeFocused();
    await sheet(page).getByRole('button', { name: 'Close' }).tap();
    await expectClosed(page);

    await openSheet(page);
    await page.keyboard.press('Escape');
    await expectClosed(page);

    await openSheet(page);
    await page.goBack();
    await expectClosed(page);
    // Forward has nothing to open: it returns by itself.
    await page.goForward();
    await expectClosed(page);

    expect(await page.evaluate(() => history.state)).toBeNull();
    await page.goBack();
    expect(await page.evaluate(() => history.state)).toEqual({ below: true });
    await expect(heading(page)).toBeVisible();
  });

  test('Tab stays in the sheet', async () => {
    await openSheet(page);
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press(i < 4 ? 'Tab' : 'Shift+Tab');
      expect(await sheet(page).evaluate((el) => el.contains(document.activeElement) && document.activeElement !== el)).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expectClosed(page);
  });

  test('a draft in the panel survives turning the phone', async () => {
    await openSheet(page);
    // This panel has no field of its own: one put into its content is lost if the content is mounted again.
    await panel(page).evaluate((el) => {
      const field = document.createElement('textarea');
      field.setAttribute('aria-label', 'Draft');
      el.lastElementChild!.append(field);
    });
    const draft = page.getByLabel('Draft');
    await draft.fill('half a thought');
    await page.setViewportSize(TURNED);
    await expect(sheet(page)).toHaveCount(0);
    await expect(panel(page)).toBeVisible();
    await expect(draft).toHaveValue('half a thought');
    await expect(draft).toBeFocused();
    await expect.poll(() => steps(page)).toBe(0);
    await page.setViewportSize(PHONE);
    await expect(sheet(page)).toBeVisible();
    await expect(draft).toHaveValue('half a thought');
    await expect(draft).toBeFocused();
    await expect.poll(() => steps(page)).toBe(1);
    await page.goBack();
    await expectClosed(page);
  });

  test('a page reloaded with the sheet open leaves no entry behind, and going to another screen neither', async () => {
    await openSheet(page);
    await page.reload();
    await goToSourceControl(page);
    await expect.poll(() => steps(page)).toBe(0);

    await openSheet(page);
    await primaryNav(page).getByRole('button', { name: 'Agents', exact: true }).tap();
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => steps(page)).toBe(0);
    expect(ctx.consoleErrors).toEqual([]);
  });
});

test('with a mouse at 1280px it is the panel it was: beside main, dragged, its width saved', async () => {
  const ctx = await launch(false);
  const { page } = ctx;
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(opener(page)).toBeHidden();
    const side = page.getByRole('complementary', { name: 'Needs you' });
    expect(await box(side)).toMatchObject({ x: 1280 - 320, width: 320 });
    const handle = page.getByRole('separator', { name: 'Resize the source control sidebar' });
    const at = await box(handle);
    const y = at.y + 200;
    await page.mouse.move(at.x, y);
    await page.mouse.down();
    await page.mouse.move(at.x - 100, y, { steps: 4 });
    await page.mouse.up();
    expect((await box(side)).width).toBe(420);
    await page.reload();
    await goToSourceControl(page);
    await expect.poll(async () => (await box(side)).width).toBe(420);
    expect(await page.evaluate(() => history.state)).toBeNull();
  } finally {
    await ctx.close();
  }
});
