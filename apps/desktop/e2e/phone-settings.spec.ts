import { rm } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { expectFieldText, expectFingerSize, phoneShot, touch } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Settings on a phone (wiki screen-settings.md › On a phone): the list of sections, then one section at full width with a
 * Back button; search, a link to one setting, the help texts and a saved change, by touch. And at 1280px the two columns
 * it always had. The built web server in a real browser.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
const AREA = 'settings';

/** Every section of the list, and the heading its page has. */
const SECTIONS = [
  'Claude Code', 'Antigravity', 'Codex', 'Agents', 'Orchestrator', 'Techniques', 'Permissions', 'Projects', 'Artifacts & claude.ai',
  'Extensions', 'Keyboard shortcuts', 'Appearance', 'Editor', 'Privacy', 'Updates', 'Diagnostics',
];

let repo: string;

test.describe.configure({ timeout: 120_000 });
test.beforeAll(() => {
  repo = makeLineRepo('oide-e2e-settings-');
});
test.afterAll(() => rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));

async function launch(phone: boolean): Promise<LaunchedWebApp> {
  const ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo }, { phone });
  const opened = invoker(ctx.page)('projects.open', {});
  await ctx.page.getByRole('button', { name: 'Select this folder' }).click();
  await ctx.page.getByRole('button', { name: 'Trust project' }).click();
  expect(await opened).toMatchObject({ trusted: true });
  return ctx;
}

const rail = (page: Page, name: string) => primaryNav(page).getByRole('button', { name, exact: true });
const list = (page: Page) => page.getByRole('navigation', { name: 'Settings' });
const search = (page: Page) => page.getByRole('searchbox', { name: 'Search settings' });
const back = (page: Page) => page.getByRole('button', { name: 'Back to all settings' });
const title = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const steps = (page: Page) => page.evaluate(() => (history.state as { oideBackSteps?: number } | null)?.oideBackSteps ?? 0);
const box = async (l: Locator) => (await l.boundingBox())!;

/** The list, whatever Settings showed before. */
async function openList(page: Page): Promise<void> {
  await rail(page, 'Agents').tap();
  await rail(page, 'Settings').tap();
  await expect(list(page)).toBeVisible();
  await expect(page.getByRole('main')).toHaveCount(0);
}

async function openSection(page: Page, name: string): Promise<void> {
  await list(page).getByRole('button', { name, exact: true }).tap();
  await expect(title(page, name)).toBeInViewport({ ratio: 1 });
  await expect(list(page)).toBeHidden();
}

test.describe('on a phone', () => {
  let ctx: LaunchedWebApp;
  let page: Page;

  test.beforeAll(async () => {
    ctx = await launch(true);
    page = ctx.page;
  });
  test.afterAll(() => ctx?.close());
  test.beforeEach(async () => {
    await page.setViewportSize(PHONE);
    await openList(page);
  });

  for (const size of [PHONE, SMALL_PHONE]) {
    test(`every section opens at full width and Back returns to the list, at ${size.width}px`, async () => {
      await page.setViewportSize(size);
      // The app follows the window's new size a moment later (lib/viewport.ts).
      await expect.poll(async () => (await box(page.locator('body > #root'))).height).toBe(size.height);
      const area = await box(page.locator('[data-screen="settings"]'));
      expect(area.x + area.width).toBe(size.width);
      expect(await box(page.getByRole('complementary', { name: 'Settings sections' }))).toEqual(area);
      await expect(page.getByRole('separator')).toHaveCount(0);
      await expect(list(page).getByRole('button')).toHaveText(SECTIONS);
      await expectFingerSize(search(page));
      await expectFieldText(page);
      await phoneShot(page, AREA, 'list');

      for (const name of SECTIONS) {
        const button = list(page).getByRole('button', { name, exact: true });
        await expectFingerSize(button);
        await openSection(page, name);
        expect(await box(page.getByRole('main')), name).toMatchObject({ x: area.x, width: area.width });
        const close = await box(back(page));
        expect(Math.min(close.width, close.height)).toBeGreaterThanOrEqual(44);
        // Beside or below its control, a row's text has room to read, and the control ends where the row does.
        const rows = await page.getByRole('main').locator('[data-settings-row]:visible').evaluateAll((all) =>
          all.map((row) => ({
            text: row.firstElementChild!.getBoundingClientRect().width,
            right: Math.max(...[...row.children].map((c) => c.getBoundingClientRect().right)) - row.getBoundingClientRect().right,
          })),
        );
        for (const row of rows) {
          expect(row.text, `a row's text in ${name}`).toBeGreaterThanOrEqual(150);
          expect(row.right, `a row's control in ${name}`).toBeLessThanOrEqual(1);
        }
        await back(page).tap();
        await expect(button).toBeFocused();
        await expect(page.getByRole('main')).toHaveCount(0);
      }
    });
  }

  test("the browser's Back returns to the list, and a search result opens its section on the row it found", async () => {
    await openSection(page, 'Privacy');
    await expect.poll(() => steps(page)).toBe(1);
    await page.goBack();
    await expect(list(page)).toBeVisible();
    await expect.poll(() => steps(page)).toBe(0);

    await search(page).fill('reviewer rounds');
    await expect(list(page).getByRole('button')).toHaveText(['Agents']);
    await openSection(page, 'Agents');
    await back(page).tap();
    await search(page).fill('teaching tips');
    await openSection(page, 'Appearance');
    const row = page.locator('[data-settings-row]').filter({ hasText: 'Teaching tips' });
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport({ ratio: 1 });
    await back(page).tap();
    await expect(search(page)).toHaveValue('teaching tips');
    await search(page).fill('');
  });

  test('a link to one setting shows it below the header, and Back leads to the list', async () => {
    const invoke = invoker(page);
    // "Bypass on" in the orchestrator's panel is such a link, there while the setting is on.
    await invoke('settings.update', { patch: { orchestrator: { bypassApprovals: true } } });
    for (const size of [PHONE, SMALL_PHONE]) {
      await page.setViewportSize(size);
      await rail(page, 'Agents').tap();
      await page.getByRole('button', { name: /^Orchestrator, / }).tap();
      await page.getByRole('dialog', { name: 'Orchestrator' }).getByRole('button', { name: /Bypass/ }).tap();
      await expect(title(page, 'Orchestrator')).toBeInViewport({ ratio: 1 });
      const setting = page.locator('#settings-orchestrator-approvals');
      await expect(setting).toBeFocused();
      const row = page.locator('[data-settings-row]').filter({ hasText: 'Bypass all permissions' });
      // What loads late above it does not push it away.
      await page.waitForTimeout(1000);
      await expect(setting).toBeInViewport({ ratio: 1 });
      await expect(row.first()).toBeInViewport({ ratio: 1 });
      expect((await box(setting)).y).toBeGreaterThanOrEqual((await box(page.getByRole('main'))).y);
      await phoneShot(page, AREA, 'deep-link');
      await page.goBack();
      await expect(list(page)).toBeVisible();
    }
    await invoke('settings.update', { patch: { orchestrator: { bypassApprovals: false } } });
  });

  test('every help text opens with a tap, inside the window, and closes with a second one or one elsewhere', async () => {
    const shown = page.getByRole('tooltip').filter({ visible: true });
    let texts = 0;
    for (const size of [PHONE, SMALL_PHONE]) {
      await page.setViewportSize(size);
      await openList(page);
      for (const name of SECTIONS) {
        await openSection(page, name);
        const marks = page.getByRole('main').getByRole('button', { name: /^About / }).filter({ visible: true });
        // A section can draw its rows after a load.
        if (name === 'Projects') await expect(marks.first()).toBeVisible();
        for (const mark of await marks.all()) {
          // Away from the edges of what scrolls, which cut the area around the mark.
          await mark.evaluate((el) => el.scrollIntoView({ block: 'center' }));
          await expectFingerSize(mark);
          await mark.tap();
          await expect(shown).toHaveCount(1);
          const b = await box(shown);
          expect(b.x).toBeGreaterThanOrEqual(0);
          expect(b.y).toBeGreaterThanOrEqual(0);
          expect(b.x + b.width).toBeLessThanOrEqual(size.width);
          expect(b.y + b.height).toBeLessThanOrEqual(size.height);
          if (texts++ === 0 || (size === SMALL_PHONE && name === 'Projects')) await phoneShot(page, AREA, 'help-text');
          await mark.tap();
          await expect(shown).toHaveCount(0);
        }
        if (await marks.count()) {
          await marks.first().tap();
          await expect(shown).toHaveCount(1);
          await touch(page, { x: size.width - 6, y: (await box(page.getByRole('main'))).y + 6 });
          await expect(shown).toHaveCount(0);
        }
        await back(page).tap();
      }
    }
    expect(texts).toBeGreaterThan(10);
  });

  test('buttons, pills and tabs are finger-sized, and a changed setting is saved', async () => {
    await openSection(page, 'Claude Code');
    for (const tab of await page.getByRole('tablist').getByRole('tab').all()) await expectFingerSize(tab);
    await expectFingerSize(page.getByRole('main').getByRole('button', { name: '+ Add account' }));
    await page.getByRole('tab', { name: 'Models' }).tap();
    await expect(title(page, 'Claude Code')).toBeVisible();
    await back(page).tap();

    await openSection(page, 'Updates');
    for (const pill of await page.getByRole('radiogroup').getByRole('radio').all()) await expectFingerSize(pill);
    await back(page).tap();

    await openSection(page, 'Agents');
    const max = page.getByRole('spinbutton', { name: 'Max agents running at once' });
    await expectFingerSize(max);
    await phoneShot(page, AREA, 'section');
    await page.setViewportSize(SMALL_PHONE);
    await phoneShot(page, AREA, 'section');
    await page.setViewportSize(PHONE);
    await max.fill('5');
    await expect.poll(async () => ((await invoker(page)('settings.get', undefined)) as { agents: { maxRunning: number } }).agents.maxRunning).toBe(5);
    await page.reload();
    await openList(page);
    await openSection(page, 'Agents');
    await expect(max).toHaveValue('5');
    expect(ctx.consoleErrors).toEqual([]);
  });
});

test('a field that saves when it loses the focus is saved by leaving with Back, and kept when the phone is turned', async () => {
  const ctx = await launch(true);
  const { page } = ctx;
  const saved = async () => ((await invoker(page)('settings.get', undefined)) as { orchestrator: { confirmSeconds: number } }).orchestrator.confirmSeconds;
  const countdown = page.getByRole('spinbutton', { name: 'Countdown' });
  try {
    for (const [seconds, leave] of [
      [9, () => page.goBack()],
      [11, () => back(page).tap()],
      [13, () => rail(page, 'Agents').tap()],
    ] as const) {
      await openList(page);
      await openSection(page, 'Orchestrator');
      await expect.poll(() => steps(page)).toBe(1);
      await countdown.fill(String(seconds));
      await expect(countdown).toBeFocused();
      await leave();
      await expect(countdown).toHaveCount(0);
      await expect.poll(saved).toBe(seconds);
    }

    await page.setViewportSize({ width: 844, height: 390 });
    await rail(page, 'Settings').tap();
    const flags = page.getByRole('textbox', { name: 'Extra CLI flags' });
    await flags.fill('--verbose');
    await page.setViewportSize(PHONE);
    await expect(title(page, 'Claude Code')).toBeVisible();
    await expect(flags).toHaveValue('--verbose');
    await expect(flags).toBeFocused();
    expect(ctx.consoleErrors).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('with a mouse at 1280px it is the two columns it was, the list at its saved width', async () => {
  const ctx = await launch(false);
  const { page } = ctx;
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await rail(page, 'Settings').click();
    const aside = page.getByRole('complementary', { name: 'Settings sections' });
    const main = page.getByRole('main');
    expect((await box(aside)).width).toBe(230);
    expect(await box(main)).toMatchObject({ x: 56 + 230, width: 1280 - 56 - 230 });
    await expect(main.getByRole('heading', { level: 1, name: 'Claude Code' })).toBeVisible();
    await expect(back(page)).toHaveCount(0);
    const item = list(page).getByRole('button', { name: 'Agents', exact: true });
    expect((await box(item)).height).toBe(32);
    expect((await box(search(page))).height).toBe(34);
    await item.click();
    await expect(item).toHaveAttribute('aria-current', 'page');
    expect((await box(page.getByRole('spinbutton', { name: 'Max agents running at once' }))).height).toBe(34);
    expect(await main.evaluate((el) => getComputedStyle(el).padding)).toBe('22px 32px');

    const handle = page.getByRole('separator', { name: 'Resize the settings sections' });
    const at = await box(handle);
    await page.mouse.move(at.x, at.y + 300);
    await page.mouse.down();
    await page.mouse.move(at.x + 70, at.y + 300, { steps: 4 });
    await page.mouse.up();
    expect((await box(aside)).width).toBe(300);
    await page.reload();
    await rail(page, 'Settings').click();
    await expect.poll(async () => (await box(aside)).width).toBe(300);
    expect(await page.evaluate(() => history.state)).toBeNull();
  } finally {
    await ctx.close();
  }
});
