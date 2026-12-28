import { expect, test, type Locator, type Page } from '@playwright/test';
import { primaryNav } from './autopilot-setup';
import { expectInReach, goToScreen, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Side panels as sheets on a phone (wiki phone.md), on the Marketplace, whose extension details are one: Close, Esc and the
 * browser's Back close it and leave nothing in the history, focus goes in and back, its content stays mounted when the
 * phone is turned or the window made wide; and at 1280px it is the panel it was. The built web server in a real browser.
 */

const PHONE = { width: 390, height: 844 };
const TURNED = { width: 844, height: 390 };
/** A window made wide (a tablet's split view): the panel is beside main there. */
const WIDE = { width: 844, height: 900 };
const AREA = 'sheets';

test.describe.configure({ timeout: 90_000 });

async function launch(phone: boolean): Promise<LaunchedWebApp> {
  const ctx = await launchWebApp({}, { phone });
  ctx.page.setDefaultTimeout(10_000);
  await goToMarketplace(ctx.page);
  return ctx;
}

async function goToMarketplace(page: Page): Promise<void> {
  await goToScreen(page, 'Marketplace');
  await expect(opener(page)).toBeVisible();
}

const main = (page: Page) => page.getByRole('main');
/** The first extension of the list. */
const opener = (page: Page) => main(page).getByRole('listitem').getByRole('button').first();
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Extension details' });
const panel = (page: Page) => page.locator('[data-panel="marketplace.details"]');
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
  await expect(main(page)).toBeVisible();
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
    const area = await box(page.locator('[data-screen="marketplace"]'));
    await expect(panel(page)).toBeHidden();
    await phoneShot(page, AREA, 'marketplace-closed');

    await openSheet(page);
    expect(await box(sheet(page))).toEqual(area);
    expect(area.x + area.width).toBe(PHONE.width);
    await expect(sheet(page).getByRole('heading', { name: 'Extension details', exact: true })).toBeInViewport({ ratio: 1 });
    const close = await box(sheet(page).getByRole('button', { name: 'Close' }));
    expect(Math.min(close.width, close.height)).toBeGreaterThanOrEqual(44);
    await expect(page.getByRole('separator', { name: 'Resize the extension details' })).toHaveCount(0);
    await expectInReach(sheet(page));
    await phoneShot(page, AREA, 'marketplace-open');

    // Its own scrolling, under a title that stays.
    await page.setViewportSize({ width: 390, height: 260 });
    // The app takes the new height a moment after the window has it; until then nothing overflows.
    await expect.poll(async () => { const b = await box(sheet(page)); return b.y + b.height; }).toBeLessThan(260);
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
    await expect(main(page)).toBeVisible();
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

  test('a draft in the panel survives turning the phone, and a window made wide', async () => {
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
    await expect.poll(async () => (await box(sheet(page))).width).toBe(TURNED.width);
    await expect(draft).toHaveValue('half a thought');
    await expect(draft).toBeFocused();
    expect(await steps(page)).toBe(1);
    await page.setViewportSize(WIDE);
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
    await goToMarketplace(page);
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
    const side = page.getByRole('complementary', { name: 'Extension details' });
    expect(await box(side)).toMatchObject({ x: 1280 - 380, width: 380 });
    await opener(page).click();
    await expect(sheet(page)).toHaveCount(0);
    expect(await steps(page)).toBe(0);
    const handle = page.getByRole('separator', { name: 'Resize the extension details' });
    const at = await box(handle);
    const y = at.y + 200;
    await page.mouse.move(at.x, y);
    await page.mouse.down();
    await page.mouse.move(at.x - 100, y, { steps: 4 });
    await page.mouse.up();
    expect((await box(side)).width).toBe(480);
    await page.reload();
    await goToMarketplace(page);
    await expect.poll(async () => (await box(side)).width).toBe(480);
    expect(await page.evaluate(() => history.state)).toBeNull();
  } finally {
    await ctx.close();
  }
});
