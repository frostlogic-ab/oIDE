import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, goToScreen, middleOf, phoneShot, touch } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The shared controls by touch and at phone size (wiki phone.md), on the built web server in a real browser: finger
 * sizes and field text, dialogs with the keyboard's room gone, long press menus, tooltips; and the sizes with a mouse.
 */

const PHONE = { width: 390, height: 844 };
/** The same window with the on-screen keyboard open. */
const KEYBOARD = { width: 390, height: 420 };
const SMALL_PHONE = { width: 360, height: 800 };
const AREA = 'controls';
/** The top bar between the logo and its buttons: a tap there does nothing itself. */
const EMPTY = { x: 120, y: 22 };

let repo: string;

test.describe.configure({ timeout: 90_000 });

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-phone-');
  // Something to commit, for the Commit dialog.
  await writeFile(join(repo, 'notes.txt'), 'notes\n');
});
test.afterAll(() => rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));

async function launch(phone: boolean): Promise<LaunchedWebApp> {
  const ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo }, { phone });
  const opened = invoker(ctx.page)('projects.open', {});
  await ctx.page.getByRole('button', { name: 'Select this folder' }).click();
  await ctx.page.getByRole('button', { name: 'Trust project' }).click();
  expect(await opened).toMatchObject({ trusted: true });
  await expect(phone ? projectsButton(ctx.page) : projectRow(ctx.page)).toBeVisible();
  return ctx;
}

const projectRow = (page: Page) => page.getByRole('group', { name: /^oide-e2e-phone-/ }).getByRole('button', { name: /^oide-e2e-phone-/ });
const projectMenu = (page: Page) => page.getByRole('menu', { name: /^Actions for oide-e2e-phone-/ });

/** On a phone the projects are a sheet that this button opens (screen-wall.md, On a phone). */
const projectsButton = (page: Page) => page.getByRole('main', { name: 'Agents' }).getByRole('button', { name: /^Projects: / });
const projectsSheet = (page: Page) => page.getByRole('dialog', { name: 'Projects', exact: true });

async function openProjects(page: Page): Promise<void> {
  await projectsButton(page).tap();
  await expect(projectsSheet(page).getByRole('group', { name: /^oide-e2e-phone-/ })).toBeVisible();
}

async function closeProjects(page: Page): Promise<void> {
  await projectsSheet(page).getByRole('button', { name: 'Close' }).tap();
  await expect(projectsSheet(page)).toHaveCount(0);
}

async function newArtifact(page: Page): Promise<Locator> {
  await goToScreen(page, 'Artifacts');
  await page.getByRole('button', { name: '+ New artifact' }).click();
  const dialog = page.getByRole('dialog', { name: 'New artifact' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openSettings(page: Page, section: string): Promise<void> {
  await goToScreen(page, 'Settings');
  await page.getByRole('button', { name: section, exact: true }).last().click();
}

const heightOf = async (l: Locator) => (await l.boundingBox())!.height;
const textSize = (l: Locator) => l.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));

test.describe('by touch', () => {
  let ctx: LaunchedWebApp;
  let page: Page;

  test.beforeAll(async () => {
    ctx = await launch(true);
    page = ctx.page;
  });
  test.afterAll(() => ctx?.close());
  test.beforeEach(async () => {
    await page.setViewportSize(PHONE);
    await goToScreen(page, 'Agents');
  });

  test('shared controls are 44px high for a finger, and fields have 16px text', async () => {
    const dialog = await newArtifact(page);
    await expectFieldText(dialog);
    for (const field of [dialog.getByLabel('Title'), dialog.getByLabel('Project', { exact: true })]) await expectFingerSize(field);
    for (const option of await dialog.getByRole('radiogroup', { name: 'Kind' }).getByRole('radio').all()) await expectFingerSize(option);
    for (const name of ['Close', 'Cancel', 'Create', 'Files']) await expectFingerSize(dialog.getByRole('button', { name, exact: true }));
    await dialog.getByRole('button', { name: 'Cancel' }).tap();

    await goToScreen(page, 'Agents');
    await page.getByRole('button', { name: /Spawn agent/ }).first().tap();
    const spawn = page.getByRole('dialog', { name: 'Spawn an agent' });
    await expectFingerSize(spawn.getByLabel('Goal'));
    // A field whose own class sets an important text size (`text-[12.5px]!`).
    await spawn.getByRole('button', { name: '+ Artifact, file or URL' }).tap();
    await spawn.getByRole('radio', { name: 'File', exact: true }).tap();
    await expect(spawn.getByLabel('File path in the project')).toBeVisible();
    await expectFieldText(spawn);
    await spawn.getByRole('button', { name: 'Close' }).tap();

    // So has the message of the Commit dialog, which gets the focus as the dialog opens.
    await openProjects(page);
    await touch(page, await middleOf(projectRow(page)), { holdMs: 700 });
    await projectMenu(page).getByRole('menuitem', { name: 'Commit…' }).tap();
    const commit = page.getByRole('dialog', { name: /^Commit to / });
    await expect(commit.getByLabel('Commit message')).toBeFocused();
    await expectFieldText(commit);
    await expectFingerSize(commit.getByLabel('Commit message'));
    for (const file of await commit.getByRole('checkbox').all()) await expectFingerSize(file);
    await commit.getByRole('button', { name: 'Cancel' }).tap();
    await closeProjects(page);

    // Fields outside the kit too.
    await openSettings(page, 'Orchestrator');
    await expectFingerSize(page.getByRole('switch').first());
    await expectFieldText(page);
    await openSettings(page, 'Claude Code');
    for (const tab of await page.getByRole('tablist').getByRole('tab').all()) await expectFingerSize(tab);
  });

  test('a segmented control wider than its place scrolls inside itself, with the picked option in view', async () => {
    const dialog = await newArtifact(page);
    await page.setViewportSize({ width: 280, height: 700 });
    const kinds = dialog.getByRole('radiogroup', { name: 'Kind' });
    expect(await kinds.evaluate((g) => g.scrollWidth > g.clientWidth)).toBe(true);
    await expectInReach(dialog);
    await kinds.getByRole('radio', { name: 'Doc' }).press('End');
    const [box, board] = [(await kinds.boundingBox())!, (await kinds.getByRole('radio', { name: 'Board', exact: true }).boundingBox())!];
    expect(board.x + board.width).toBeLessThanOrEqual(box.x + box.width + 1);
    await dialog.getByRole('button', { name: 'Close' }).tap();
  });

  test('a dialog with a long body keeps its title and footer in view, and the body scrolls', async () => {
    await page.getByRole('button', { name: /Spawn agent/ }).first().tap();
    const spawn = page.getByRole('dialog', { name: 'Spawn an agent' });
    for (const size of [PHONE, KEYBOARD]) {
      await page.setViewportSize(size);
      await expectFooterInView(spawn, size, 'Spawn an agent', 'Cancel');
      // Spawn is the screen there (screen-spawn.md, On a phone).
      expect(await spawn.boundingBox()).toMatchObject({ x: 0, width: size.width });
    }
    await spawn.getByRole('button', { name: 'Cancel' }).tap();

    await page.setViewportSize(PHONE);
    const dialog = await newArtifact(page);
    await expectInReach(dialog);
    // The full width, with small margins.
    expect(await dialog.boundingBox()).toMatchObject({ x: 8, width: PHONE.width - 16 });
    // The keyboard opens: the field that has the focus stays in view.
    const project = dialog.getByLabel('Project', { exact: true });
    await project.focus();
    await page.setViewportSize(KEYBOARD);
    await expectFooterInView(dialog, KEYBOARD, 'New artifact', 'Create');
    await expect(project).toBeInViewport({ ratio: 1 });
    await expectInReach(dialog);
    await dialog.getByRole('button', { name: 'Close' }).tap();
  });

  test('Sketch, which has a minimum size of its own, covers the window', async () => {
    await page.getByRole('button', { name: /Spawn agent/ }).first().tap();
    const spawn = page.getByRole('dialog', { name: 'Spawn an agent' });
    await spawn.getByRole('button', { name: 'Sketch', exact: true }).tap();
    const sketch = page.getByRole('dialog', { name: 'Sketch', exact: true });
    await expect(sketch.locator('canvas').first()).toBeVisible({ timeout: 20_000 });
    for (const size of [PHONE, KEYBOARD]) {
      await page.setViewportSize(size);
      await expect.poll(() => sketch.boundingBox()).toEqual({ x: 0, y: 0, ...size });
      for (const name of ['Close', 'Cancel', /^Attach sketch/]) await expect(sketch.getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) })).toBeInViewport({ ratio: 1 });
      await phoneShot(page, AREA, 'sketch');
    }
    await sketch.getByRole('button', { name: 'Cancel' }).tap();
    await expect(sketch).toHaveCount(0);
    await page.setViewportSize(PHONE);
    await spawn.getByRole('button', { name: 'Close' }).tap();
  });

  test('a long press opens the right-click menu once; a tap and a scroll do not', async () => {
    await openProjects(page);
    const row = projectRow(page);
    const at = await middleOf(row);
    await page.evaluate(() => {
      const seen = { menus: 0, clicks: 0 };
      Object.assign(window, { seen });
      window.addEventListener('contextmenu', () => seen.menus++);
      document.addEventListener('click', () => seen.clicks++, true);
    });
    const seen = () => page.evaluate(() => (window as unknown as { seen: { menus: number; clicks: number } }).seen);

    await touch(page, at, { path: [15, 30, 60].map((d) => ({ x: at.x, y: at.y + d })), holdMs: 900 });
    await expect(projectMenu(page)).toHaveCount(0);
    expect(await seen()).toEqual({ menus: 0, clicks: 0 });

    // Held well past the browser's own long press, which sends a second `contextmenu` where it exists.
    await touch(page, at, { holdMs: 1200 });
    await expect(projectMenu(page)).toHaveCount(1);
    await page.waitForTimeout(400);
    await expect(projectMenu(page)).toHaveCount(1);
    expect(await seen()).toEqual({ menus: 1, clicks: 0 });
    await expect(row).toHaveAttribute('aria-pressed', 'false');
    expect(await page.evaluate(() => String(getSelection()))).toBe('');
    for (const item of await projectMenu(page).getByRole('menuitem').all()) await expectFingerSize(item);
    await expectInReach(projectMenu(page));

    // What opening it causes (the keyboard goes away) does not close it; a touch elsewhere does.
    await page.setViewportSize(KEYBOARD);
    await page.setViewportSize(PHONE);
    await expect(projectMenu(page)).toBeVisible();
    await touch(page, EMPTY);
    await expect(projectMenu(page)).toHaveCount(0);

    // A tap chooses the project, which closes the sheet.
    await touch(page, at);
    await expect(projectsSheet(page)).toHaveCount(0);
    await expect(projectMenu(page)).toHaveCount(0);
    await expect(projectsButton(page)).toHaveAccessibleName(/^Projects: oide-e2e-phone-/);
    await openProjects(page);
    await expect(row).toHaveAttribute('aria-pressed', 'true');
    await projectsSheet(page).getByRole('button', { name: /^All projects/ }).tap();
    await expect(projectsButton(page)).toHaveAccessibleName('Projects: All projects');
  });

  test('a tap leaves no tooltip behind; an info button shows its own until the next tap', async () => {
    const shown = page.getByRole('tooltip').filter({ visible: true });
    for (const screen of ['Artifacts', 'Agents']) {
      await primaryNav(page).getByRole('button', { name: screen, exact: true }).tap();
      await page.waitForTimeout(300);
      await expect(shown).toHaveCount(0);
    }
    await openSettings(page, 'Projects');
    const info = page.getByRole('main').getByRole('button', { name: /^About / }).first();
    await info.tap();
    await expect(shown).toHaveCount(1);
    await touch(page, EMPTY);
    await expect(shown).toHaveCount(0);
  });

  test('pictures at 390 × 844 and 360 × 800', async () => {
    for (const size of [PHONE, SMALL_PHONE]) {
      await page.setViewportSize(size);
      await goToScreen(page, 'Agents');
      await openProjects(page);
      await touch(page, await middleOf(projectRow(page)), { holdMs: 700 });
      await expect(projectMenu(page)).toBeVisible();
      await phoneShot(page, AREA, 'menu');
      await page.keyboard.press('Escape');
      await expect(projectMenu(page)).toHaveCount(0);
      await closeProjects(page);

      const dialog = await newArtifact(page);
      await phoneShot(page, AREA, 'dialog');
      await page.setViewportSize({ ...size, height: 420 });
      await expectFooterInView(dialog, { ...size, height: 420 }, 'New artifact', 'Create');
      await phoneShot(page, AREA, 'dialog-short-window');
      await page.setViewportSize(size);
      await dialog.getByRole('button', { name: 'Close' }).tap();

      await page.getByRole('main').getByRole('button', { name: 'More actions', exact: true }).tap();
      await page.getByRole('menuitem', { name: 'Research…' }).tap();
      const form = page.getByRole('dialog', { name: /Research/ });
      await expect(form).toBeVisible();
      await expectInReach(form);
      await phoneShot(page, AREA, 'form');
      await form.getByRole('button', { name: 'Cancel' }).tap();
    }
  });
});

/** Title and footer button lie inside the window, and the box between them scrolls. */
async function expectFooterInView(dialog: Locator, size: { width: number; height: number }, title: string, action: string): Promise<void> {
  await expect(dialog.getByRole('heading', { name: title, exact: true })).toBeInViewport({ ratio: 1 });
  await expect(dialog.getByRole('button', { name: action, exact: true })).toBeInViewport({ ratio: 1 });
  const box = (await dialog.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
  const scrolled = await dialog.evaluate((d) => {
    const body = [...d.children].find((c) => getComputedStyle(c).overflowY === 'auto' && c.scrollHeight > c.clientHeight + 1);
    if (!body) return 0;
    const before = body.scrollTop;
    body.scrollTop = body.scrollHeight;
    const by = body.scrollTop;
    body.scrollTop = before;
    return by;
  });
  expect(scrolled, 'the body scrolls').toBeGreaterThan(0);
}

test('with a mouse at 1280px the sizes are the desktop ones', async () => {
  const ctx = await launch(false);
  const { page } = ctx;
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await projectRow(page).click({ button: 'right' });
    await expect(projectMenu(page)).toBeVisible();
    expect(await heightOf(projectMenu(page).getByRole('menuitem').first())).toBe(28);
    await projectMenu(page).getByRole('menuitem', { name: 'Commit…' }).click();
    const commit = page.getByRole('dialog', { name: /^Commit to / });
    expect(await textSize(commit.getByLabel('Commit message'))).toBe(13);
    await commit.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Notifications' }).click();
    expect(await heightOf(page.getByRole('menu', { name: 'Notifications' }).getByRole('menuitem').first())).toBe(32);
    await page.keyboard.press('Escape');

    const dialog = await newArtifact(page);
    const title = dialog.getByLabel('Title');
    expect([await heightOf(title), await textSize(title)]).toEqual([34, 13]);
    expect(await heightOf(dialog.getByRole('radio', { name: 'Doc' }))).toBe(28);
    expect(await heightOf(dialog.getByRole('button', { name: 'Create', exact: true }))).toBe(32);
    expect(await dialog.getByRole('button', { name: 'Close' }).boundingBox()).toMatchObject({ width: 32, height: 32 });
    // A short window: 16px stay free above and below.
    await page.setViewportSize({ width: 1280, height: 400 });
    expect(await dialog.boundingBox()).toMatchObject({ y: 16, height: 368 });
    await dialog.getByRole('button', { name: 'Close' }).click();
    await page.setViewportSize({ width: 1280, height: 800 });

    await openSettings(page, 'Orchestrator');
    expect(await heightOf(page.getByRole('switch').first())).toBe(20);
    await openSettings(page, 'Claude Code');
    expect(await heightOf(page.getByRole('tablist').getByRole('tab').first())).toBe(34);
  } finally {
    await ctx.close();
  }
});
