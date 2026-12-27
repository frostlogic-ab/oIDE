import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { gitIn, invoker, primaryNav } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Source control on a phone (wiki screen-source-control.md), by tapping only: Review from "Ready to review" and from a
 * worktree, the ··· menu, sync, committing chosen files with the keyboard open, switching and creating a branch, and
 * the revert and diverged dialogs. Two projects with an agent's worktree each; the built web server in a real browser.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
/** The phone with the on-screen keyboard open. */
const KEYBOARD = { width: 390, height: 420 };
const AREA = 'source-control';
/** The top bar beside its controls: a tap there does nothing itself. */
const EMPTY = { x: 120, y: 22 };

const SHOP = 'storefront';
const DOCS = 'docs-site';
const TITLE = 'Remember the cards people saved at checkout';
const LONG_BRANCH = 'feature/checkout-with-saved-cards-and-vat';
const LONG_FILE = 'src/checkout/payment-methods/saved-cards/SavedCardsList.tsx';

let root: string;
let ctx: LaunchedWebApp;
let page: Page;

test.describe.configure({ mode: 'serial', timeout: 60_000 });

/** A project behind its origin by one commit, and `ahead` commits of its own. */
function makeRepo(name: string, ahead: number): string {
  const repo = join(root, name);
  const origin = join(root, 'remotes', `${name}.git`);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const git = gitIn(repo);
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  mkdirSync(join(repo, '.oide'));
  writeFileSync(join(repo, '.oide', 'permissions.json'), JSON.stringify({ version: 1, allow: ['Bash(npm test)', 'Bash(git add:*)'] }));
  writeFileSync(join(repo, 'README.md'), `# ${name}\n`);
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  git('remote', 'add', 'origin', origin);
  git('commit', '-q', '--allow-empty', '-m', 'a commit from someone else');
  git('push', '-q', '-u', 'origin', 'main');
  git('reset', '-q', '--hard', 'HEAD~1');
  for (let i = 0; i < ahead; i++) git('commit', '-q', '--allow-empty', '-m', 'not pushed');
  return repo;
}

test.beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'oide-e2e-scm-')));
  const shop = makeRepo(SHOP, 0);
  makeRepo(DOCS, 1);
  gitIn(shop)('branch', LONG_BRANCH);
  mkdirSync(join(shop, LONG_FILE, '..'), { recursive: true });
  writeFileSync(join(shop, LONG_FILE), 'export {};\n');
  writeFileSync(join(shop, 'notes.txt'), 'notes\n');

  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: root, OIDE_WEB_START_PATH: root }, { phone: true });
  page = ctx.page;
  page.setDefaultTimeout(10_000);
  const invoke = invoker(page);
  for (const [name, title] of [[SHOP, TITLE], [DOCS, 'Fix the broken links']] as const) {
    const opened = invoke('projects.open', {});
    await page.getByRole('list', { name: 'Folder contents' }).getByRole('button', { name }).tap();
    await expect(page.getByLabel('Path', { exact: true })).toHaveValue(join(root, name));
    await page.getByRole('button', { name: 'Select this folder' }).tap();
    await page.getByRole('button', { name: 'Trust project' }).tap();
    const project = (await opened) as { id: string; trusted: boolean };
    expect(project.trusted).toBe(true);
    await invoke('agents.spawn', { projectId: project.id, title, goal: 'Add feature.txt [fake-scenario:review]', mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
  }
  await expect
    .poll(async () => ((await invoke('agents.list', undefined)) as Array<{ status: string }>).map((a) => a.status), { timeout: 60_000 })
    .toEqual(['ready-for-review', 'ready-for-review']);
  await goToSourceControl();
  // "… is ready for review" lies over the page for a few seconds.
  for (const note of [TITLE, 'Fix the broken links']) await expect(page.getByText(`${note} is ready for review`)).toHaveCount(0, { timeout: 20_000 });
});
test.afterAll(async () => {
  await ctx?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const card = (name: string) => page.getByRole('region', { name, exact: true });
const row = () => card(SHOP).getByRole('listitem').filter({ hasText: TITLE });
const needsYou = () => page.getByRole('complementary', { name: 'Needs you' });
const screen = () => page.locator('[data-screen="source-control"]');
const reviewScreen = () => page.locator('[data-screen="review"]');
const shop = (...args: string[]) => gitIn(join(root, SHOP))(...args);

async function goToSourceControl(): Promise<void> {
  await primaryNav(page).getByRole('button', { name: 'Source control', exact: true }).tap();
  await expect(row()).toBeVisible();
}

/** The app follows the visible window a moment after it changed (lib/viewport.ts). */
async function resize(size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await expect.poll(() => page.locator('#root').evaluate((el) => el.getBoundingClientRect().height)).toBe(size.height);
}

/** The same picture at both phone sizes; every control in `scope` can be reached in both. */
async function shots(name: string, scope: Page | Locator): Promise<void> {
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await expectInReach(scope);
    await phoneShot(page, AREA, name);
  }
}

/** All of the text shows: nothing is cut off by an ellipsis. */
async function expectWhole(text: Locator): Promise<void> {
  await expect(text).toBeVisible();
  expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 || getComputedStyle(el).display === 'inline')).toBe(true);
  expect(await text.evaluate((el) => el.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
}

test('one scrolling column: what needs you first, then the projects, nothing cut off', async () => {
  const ready = needsYou().getByRole('link', { name: new RegExp(TITLE) });
  await expect(ready).toBeInViewport({ ratio: 1 });
  const [panel, main] = [(await needsYou().boundingBox())!, (await page.getByRole('main').boundingBox())!];
  expect(panel.y + panel.height).toBeLessThanOrEqual(main.y + 1);
  expect(panel.width).toBe(main.width);
  await expect(page.getByRole('separator')).toHaveCount(0);

  await shots('page-top', screen());
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await expectWhole(row().getByText(TITLE, { exact: true }));
    await expectWhole(row().getByText(/^oide\/\S+ · from main/));
    // Nothing is wider than the page.
    expect(await page.locator('[data-scroll="source-control"]').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await card(SHOP).evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await phoneShot(page, AREA, 'projects');
    await card(DOCS).evaluate((el) => el.scrollIntoView({ block: 'end' }));
    await phoneShot(page, AREA, 'projects-end');
  }
  for (const name of [`Pull ${SHOP}`, `Switch branch in ${SHOP}, now on main`, 'Commit…', `Revert changes on main in ${SHOP}`]) {
    await expectFingerSize(card(SHOP).getByRole('button', { name, exact: true }));
  }
  await expectFingerSize(card(SHOP).getByRole('link', { name: `Files in ${SHOP}` }));
  await expectFingerSize(row().getByRole('link', { name: `Review ${TITLE}` }));
  await expectFingerSize(row().getByRole('link', { name: TITLE, exact: true }));
  await expectFingerSize(row().getByRole('button', { name: `More actions for ${TITLE}` }));
});

test('Review opens from "Ready to review" and from a worktree', async () => {
  await needsYou().getByRole('link', { name: new RegExp(TITLE) }).tap();
  await expect(reviewScreen()).toBeVisible();
  await goToSourceControl();
  await row().getByRole('link', { name: `Review ${TITLE}` }).tap();
  await expect(reviewScreen()).toBeVisible();
  await goToSourceControl();
});

test('every entry of ··· is in the window and can be tapped', async () => {
  const more = row().getByRole('button', { name: `More actions for ${TITLE}` });
  const menu = page.getByRole('menu', { name: `More actions for ${TITLE}` });
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await more.tap();
    await expect(menu.getByRole('menuitem')).toHaveCount(8);
    for (const item of await menu.getByRole('menuitem').all()) {
      await item.scrollIntoViewIfNeeded();
      await expect(item).toBeInViewport({ ratio: 1 });
      await expectFingerSize(item);
    }
    await phoneShot(page, AREA, 'row-menu');
    // Less room (the keyboard) does not close it, and it stays inside the window.
    await resize({ ...size, height: KEYBOARD.height });
    await expect(menu).toBeVisible();
    await expectInReach(menu);
    await resize(size);
    // The menu may lie over its own button: a tap beside it closes it.
    await page.touchscreen.tap(EMPTY.x, EMPTY.y);
    await expect(menu).toHaveCount(0);
  }
  await more.tap();
  await menu.getByRole('menuitem', { name: 'Remove worktree…' }).tap();
  const confirm = page.getByRole('dialog', { name: 'Remove this worktree?' });
  await expectInReach(confirm);
  await confirm.getByRole('button', { name: 'Cancel' }).tap();
  await more.tap();
  await menu.getByRole('menuitem', { name: 'Open in Files' }).tap();
  await expect(page.locator('[data-screen="files"]')).toBeVisible();
  await goToSourceControl();
});

test('Pull brings the branch up to date', async () => {
  await card(SHOP).getByRole('button', { name: `Pull ${SHOP}` }).tap();
  await expect(card(SHOP).getByText('Up to date', { exact: true })).toBeVisible();
  expect(shop('log', '-1', '--format=%s')).toBe('a commit from someone else');
});

test('chosen files are committed with the keyboard open', async () => {
  await card(SHOP).getByRole('button', { name: 'Commit…' }).tap();
  const dialog = page.getByRole('dialog', { name: 'Commit to main' });
  const message = dialog.getByLabel('Commit message');
  await expect(message).toBeVisible();
  await expectFieldText(dialog);
  await shots('commit', dialog);
  for (const box of await dialog.getByRole('checkbox').all()) await expectFingerSize(box);

  await dialog.getByRole('checkbox', { name: LONG_FILE }).tap();
  await resize(KEYBOARD);
  await message.tap();
  await message.fill('Add the notes');
  const commit = dialog.getByRole('button', { name: 'Commit 1 of 2' });
  await expect(message).toBeInViewport({ ratio: 1 });
  await expect(commit).toBeInViewport({ ratio: 1 });
  await phoneShot(page, AREA, 'commit-keyboard');
  await commit.tap();
  await expect(dialog).toHaveCount(0);
  await resize(PHONE);
  await expect(card(SHOP).getByText(/1 uncommitted file \(SavedCardsList\.tsx\)/)).toBeVisible();
  expect(shop('show', '--name-only', '--format=%s', 'HEAD').split(/\n+/)).toEqual(['Add the notes', 'notes.txt']);
});

test('the revert dialog fits, and Cancel changes nothing', async () => {
  await card(SHOP).getByRole('button', { name: `Revert changes on main in ${SHOP}` }).tap();
  const dialog = page.getByRole('dialog', { name: 'Revert changes on main?' });
  await expect(dialog).toBeVisible();
  await shots('revert', dialog);
  await expectFingerSize(dialog.getByRole('checkbox'));
  await dialog.getByRole('button', { name: 'Cancel' }).tap();
  await expect(dialog).toHaveCount(0);
  expect(shop('status', '--porcelain')).toContain('src/');
});

test('a branch is switched to and another created, and the keyboard stays closed until the field is tapped', async () => {
  const chip = () => card(SHOP).getByRole('button', { name: /^Switch branch in/ });
  const dialog = page.getByRole('dialog', { name: 'Switch branch' });
  await chip().tap();
  const pick = dialog.getByRole('button', { name: new RegExp(LONG_BRANCH) });
  await expect(pick).toBeVisible();
  // The dialog moves the focus after it opened.
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await expectFieldText(dialog);
  await shots('branch', dialog);
  await expectFingerSize(pick);
  await expectWhole(pick.getByText(LONG_BRANCH));
  await pick.tap();
  await expect(dialog).toHaveCount(0);
  await expect(chip()).toHaveAccessibleName(`Switch branch in ${SHOP}, now on ${LONG_BRANCH}`);
  await expectWhole(chip().getByText(LONG_BRANCH));
  await card(SHOP).evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await shots('long-branch', screen());

  await chip().tap();
  await dialog.getByLabel('Find or create a branch').tap();
  await resize(KEYBOARD);
  await dialog.getByLabel('Find or create a branch').fill('try again');
  await dialog.getByRole('button', { name: /^Create branch try-again/ }).tap();
  await expect(dialog).toHaveCount(0);
  await resize(PHONE);
  await expect(chip()).toHaveAccessibleName(`Switch branch in ${SHOP}, now on try-again`);
  expect(shop('branch', '--show-current')).toBe('try-again');
});

test('a diverged branch is rebased and pushed', async () => {
  await card(DOCS).getByRole('button', { name: `Rebase or merge main in ${DOCS}` }).tap();
  const dialog = page.getByRole('dialog', { name: 'main and origin/main have diverged' });
  await expect(dialog).toBeVisible();
  await shots('diverged', dialog);
  await expectFingerSize(dialog.getByRole('checkbox', { name: 'Push to origin/main when done' }));
  await dialog.getByRole('button', { name: 'Rebase and push' }).tap();
  await expect(dialog).toHaveCount(0);
  await expect(card(DOCS).getByText('Up to date', { exact: true })).toBeVisible();
  expect(ctx.consoleErrors).toEqual([]);
});
