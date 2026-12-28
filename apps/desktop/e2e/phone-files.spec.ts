import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { gitIn, invoker } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, goToScreen, middleOf, phoneShot, touch } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Files on a phone (wiki screen-files.md › On a phone), by tapping only: the tree, a file and back, New file, Rename (closing the
 * keyboard renames nothing), Delete, Discard changes, search and replace, the tabs, and history and problems in the activity
 * sheet. Three projects, one with a name of 40 letters; the built web server in a real browser.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
/** The phone with the on-screen keyboard open. */
const KEYBOARD_HEIGHT = 420;
const AREA = 'files';

const SHOP = 'storefront';
const DOCS = 'docs-site';
/** 40 letters. */
const LONG = 'billing-and-invoices-for-every-region-26';
/** The match is far from the start of the line, with much after it. */
const LONG_LINE = `const label = '${'before '.repeat(12)}'; const total = oldPrice * 2; // ${'after '.repeat(25)}`;

let root: string;
let ctx: LaunchedWebApp;
let page: Page;

test.describe.configure({ mode: 'serial', timeout: 60_000 });

function makeRepo(name: string): void {
  const repo = join(root, name);
  const files: Record<string, string> = {
    'README.md': `# ${name}\n`,
    'broken.json': '{\n  "a": 1,\n  "b": \n}\n',
    'src/checkout/cart.ts': `export const oldPrice = 10;\n${LONG_LINE}\n`,
    'src/checkout/vat.ts': 'export const vat = oldPrice / 5;\n',
    ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`src/pages/page-${String(i + 1).padStart(2, '0')}.txt`, `page ${i + 1}\n`])),
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(repo, path, '..'), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const git = gitIn(repo);
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('add', '-A');
  git('commit', '-q', '-m', 'The first files');
}

test.beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'oide-e2e-files-')));
  makeRepo(LONG);
  makeRepo(DOCS);
  makeRepo(SHOP);
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: root, OIDE_WEB_START_PATH: root }, { phone: true });
  page = ctx.page;
  page.setDefaultTimeout(10_000);
  const invoke = invoker(page);
  // The project opened last comes first.
  for (const name of [LONG, DOCS, SHOP]) {
    const opened = invoke('projects.open', {});
    await page.getByRole('list', { name: 'Folder contents' }).getByRole('button', { name }).tap();
    await expect(page.getByLabel('Path', { exact: true })).toHaveValue(join(root, name));
    await page.getByRole('button', { name: 'Select this folder' }).tap();
    await page.getByRole('button', { name: 'Trust project' }).tap();
    expect(((await opened) as { trusted: boolean }).trusted).toBe(true);
  }
  await goToScreen(page, 'Files');
  await expect(row('README.md')).toBeVisible();
});
test.afterAll(async () => {
  await ctx?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const file = (path: string) => join(root, SHOP, path);
const panel = () => page.getByRole('complementary', { name: 'File tree' });
const tree = () => page.getByRole('tree', { name: `${SHOP} (main)` });
/** A row by its own name: its accessible name goes on with its state and its "…" button. */
const row = (name: string) => tree().getByRole('treeitem', { name: new RegExp(`^${name.replace(/[.]/g, '\\.')}(?!\\S)`) });
const actions = (name: string) => tree().getByRole('button', { name: `Actions for ${name}`, exact: true });
const menu = (name: string) => page.getByRole('menu', { name: `Actions for ${name}` });
/** New file and New folder of a project are in its folder menu. */
async function folderAction(project: string, item: string): Promise<void> {
  await page.getByRole('button', { name: `Folder actions for ${project}` }).tap();
  await page.getByRole('menu', { name: `Folder actions for ${project}` }).getByRole('menuitem', { name: item }).tap();
}
const tab = (name: string) => page.getByRole('tab', { name: new RegExp(`^${name}`) });
const back = () => page.getByRole('button', { name: /^Back to the/ });
const search = () => page.getByRole('complementary', { name: 'Search' });
const code = () => page.getByTestId('monaco-host').locator('.view-lines');
const treePlace = () => panel().evaluate((el) => [...el.children].find((c) => c.scrollHeight > c.clientHeight + 1)?.scrollTop ?? 0);
const scrollTree = (to: number) => panel().evaluate((el, top) => void ([...el.children].find((c) => c.scrollHeight > c.clientHeight + 1)!.scrollTop = top), to);

/** The app follows the visible window a moment after it changed (lib/viewport.ts). */
async function resize(size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await expect.poll(() => page.locator('#root').evaluate((el) => el.getBoundingClientRect().height)).toBe(size.height);
}

/** The phone's own Back. What is open has its entry in the browser's history a moment after it opened (lib/backStep.ts); before that Back leaves oIDE. */
async function phoneBack(steps = 1): Promise<void> {
  await expect.poll(() => page.evaluate(() => (history.state as { oideBackSteps?: number } | null)?.oideBackSteps ?? 0)).toBe(steps);
  await page.goBack();
}

/** The same picture at both phone sizes; every control in `scope` can be reached in both. */
async function shots(name: string, scope: Page | Locator = page): Promise<void> {
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await expectInReach(scope);
    await phoneShot(page, AREA, name);
  }
}

test('a project name of 40 letters shows whole, closed and open', async () => {
  const header = panel().getByRole('button', { name: LONG }).and(page.locator('[aria-expanded]:not([aria-haspopup])'));
  const name = header.getByText(LONG, { exact: true });
  const branch = page.getByLabel(`Branch or worktree shown for ${LONG}`);
  /** Nothing of it is cut off, by an ellipsis or by its row. */
  const whole = () =>
    name.evaluate((el) => {
      const own = el.getBoundingClientRect();
      const row = el.closest('button')!.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight && own.top >= row.top && own.bottom <= row.bottom;
    });
  for (const open of [false, true]) {
    if (open) await header.tap();
    await expect(header).toHaveAttribute('aria-expanded', String(open));
    // The branch has its own row, in an open project only.
    await expect(branch).toHaveCount(open ? 1 : 0);
    for (const size of [SMALL_PHONE, PHONE]) {
      await resize(size);
      await expect(name).toBeInViewport({ ratio: 1 });
      expect(await whole(), `${size.width}px, ${open ? 'open' : 'closed'}`).toBe(true);
    }
  }
  await expectFingerSize(branch);
  await shots('long-name', panel());
  await header.tap();
  await expect(branch).toHaveCount(0);
});

test('the tree shows first; New file asks for a name, creates the file and opens it', async () => {
  await expect(back()).toHaveCount(0);
  await expectFingerSize(row('README.md'));
  await expectFingerSize(page.getByLabel(`Branch or worktree shown for ${SHOP}`));
  for (const button of await panel().getByRole('toolbar').getByRole('button').all()) await expectFingerSize(button);
  await row('src').tap();
  await expect(row('checkout')).toBeVisible();
  await shots('tree');

  await folderAction(SHOP, 'New file…');
  const name = tree().getByRole('textbox', { name: 'New file name' });
  await expect(name).toBeFocused();
  await expectFieldText(tree());
  await expect(tree().getByRole('button', { name: 'Save' })).toBeDisabled();
  // Nothing is wrong before a name was typed or tried.
  await expect(tree().getByRole('alert')).toHaveCount(0);
  await expect(name).toHaveAttribute('aria-invalid', 'false');
  await phoneShot(page, AREA, 'new-file');
  await name.press('Enter');
  await expect(tree().getByRole('alert')).toContainText('must be provided');
  await name.fill('README.md');
  await expect(tree().getByRole('alert')).toContainText('already exists');
  await expect(tree().getByRole('alert')).toBeInViewport({ ratio: 1 });
  await name.fill('notes.txt');
  await tree().getByRole('button', { name: 'Save' }).tap();
  await expect(tab('notes.txt')).toHaveAttribute('aria-selected', 'true');
  await expect(panel()).toHaveCount(0);
  expect(existsSync(file('notes.txt'))).toBe(true);

  await expectFingerSize(back());
  await back().tap();
  await expect(row('notes.txt')).toBeVisible();
  await expect(row('checkout')).toBeVisible();
});

test('Rename: closing the keyboard keeps the old name and what was typed, Save renames, Cancel does not', async () => {
  await expectFingerSize(actions('notes.txt'));
  await actions('notes.txt').tap();
  await expect(menu('notes.txt')).toBeVisible();
  for (const item of await menu('notes.txt').getByRole('menuitem').all()) await expectFingerSize(item);
  await shots('row-menu', menu('notes.txt'));
  await menu('notes.txt').getByRole('menuitem', { name: /^Rename/ }).tap();
  const name = tree().getByRole('textbox', { name: 'Rename notes.txt' });
  await expect(name).toBeFocused();
  await name.fill('todo.txt');
  for (const button of ['Save', 'Cancel']) await expectFingerSize(tree().getByRole('button', { name: button }));
  await shots('rename', tree());

  await resize({ ...PHONE, height: KEYBOARD_HEIGHT });
  await expect(name).toBeInViewport({ ratio: 1 });
  await expect(tree().getByRole('button', { name: 'Save' })).toBeInViewport({ ratio: 1 });
  await phoneShot(page, AREA, 'rename-keyboard');
  await name.evaluate((el) => (el as HTMLElement).blur());
  await resize(PHONE);
  await expect(name).toHaveValue('todo.txt');
  // The search over the tree does not lose it either.
  await panel().getByRole('button', { name: 'Search in files' }).tap();
  await expect(search()).toBeVisible();
  await search().getByRole('button', { name: 'Close search' }).tap();
  await expect(name).toHaveValue('todo.txt');
  expect(existsSync(file('notes.txt'))).toBe(true);
  expect(existsSync(file('todo.txt'))).toBe(false);

  await tree().getByRole('button', { name: 'Save' }).tap();
  await expect(row('todo.txt')).toBeVisible();
  await expect(name).toHaveCount(0);
  expect(existsSync(file('notes.txt'))).toBe(false);
  expect(existsSync(file('todo.txt'))).toBe(true);

  await actions('todo.txt').tap();
  await menu('todo.txt').getByRole('menuitem', { name: /^Rename/ }).tap();
  await tree().getByRole('textbox', { name: 'Rename todo.txt' }).fill('other.txt');
  await tree().getByRole('button', { name: 'Cancel' }).tap();
  await expect(row('todo.txt')).toBeVisible();
  expect(existsSync(file('other.txt'))).toBe(false);
});

test('a long press opens the menu of any row; Delete asks, and a new folder can be made', async () => {
  await expect(actions('broken.json')).toHaveCount(0);
  await touch(page, await middleOf(row('todo.txt')), { holdMs: 700 });
  await menu('todo.txt').getByRole('menuitem', { name: /^Delete/ }).tap();
  const ask = page.getByRole('dialog', { name: 'Delete todo.txt?' });
  await expectInReach(ask);
  await ask.getByRole('button', { name: /^Move to/ }).tap();
  await expect(row('todo.txt')).toHaveCount(0);
  expect(existsSync(file('todo.txt'))).toBe(false);

  // With one project chosen the menu is there too.
  await page.getByRole('combobox', { name: 'Project scope' }).selectOption({ label: SHOP });
  await folderAction(SHOP, 'New folder…');
  await tree().getByRole('textbox', { name: 'New folder name' }).fill('assets');
  await tree().getByRole('button', { name: 'Save' }).tap();
  await expect(tree().getByRole('textbox')).toHaveCount(0);
  await expect(row('assets')).toBeVisible();
  expect(existsSync(file('assets'))).toBe(true);
  await page.getByRole('combobox', { name: 'Project scope' }).selectOption({ label: 'All projects' });
});

test('Back keeps the place and the open folders, also from the search and from another screen', async () => {
  await row('pages').tap();
  const target = row('page-30.txt');
  await expect(row('page-01.txt')).toBeAttached();
  await scrollTree(1100);
  await expect(target).toBeInViewport();
  const place = await treePlace();
  expect(place).toBeGreaterThan(500);
  await target.tap();
  await expect(code()).toContainText('page 30');
  await back().tap();
  await expect(target).toBeInViewport();
  expect(await treePlace()).toBe(place);

  // The phone's own Back closes the editor, not oIDE.
  await target.tap();
  await expect(tab('page-30.txt')).toBeVisible();
  await phoneBack();
  await expect(target).toBeInViewport();
  expect(await treePlace()).toBe(place);

  await panel().getByRole('button', { name: 'Search in files' }).tap();
  await search().getByRole('button', { name: 'Close search' }).tap();
  expect(await treePlace()).toBe(place);
  await goToScreen(page, 'Agents');
  await goToScreen(page, 'Files');
  await expect(target).toBeInViewport();
  expect(await treePlace()).toBe(place);
  await scrollTree(0);
  await row('pages').tap();
  await expect(row('page-01.txt')).toHaveCount(0);
});

test('Discard changes puts a file back', async () => {
  writeFileSync(file('README.md'), '# changed\n');
  const changed = tree().getByRole('treeitem', { name: /^README\.md ?, modified/ });
  await expect(changed).toBeVisible({ timeout: 15_000 });
  await touch(page, await middleOf(changed), { holdMs: 700 });
  await menu('README.md').getByRole('menuitem', { name: 'Discard changes' }).tap();
  const ask = page.getByRole('dialog', { name: 'Discard changes in README.md?' });
  await expectInReach(ask);
  await ask.getByRole('button', { name: 'Discard changes' }).tap();
  await expect(ask).toHaveCount(0);
  expect(readFileSync(file('README.md'), 'utf8')).toBe(`# ${SHOP}\n`);
});

test('search and replace: one match, one file and all, with the changed part of a long line in view', async () => {
  await panel().getByRole('button', { name: 'Search in files' }).tap();
  await expect(search()).toBeVisible();
  await search().getByLabel('Search text').fill('oldPrice');
  await expect(search().getByText('9 results in 6 files')).toBeVisible();
  // With the keyboard open two results are in view, whole, also with Replace open.
  const matches = search().getByRole('list', { name: /^Matches in / }).getByRole('button', { name: /^Line \d/ });
  const twoInView = async () => {
    for (const i of [0, 1]) await expect(matches.nth(i)).toBeInViewport({ ratio: 1 });
  };
  await resize({ ...PHONE, height: KEYBOARD_HEIGHT });
  await twoInView();
  await phoneShot(page, AREA, 'search-keyboard');
  await search().getByRole('button', { name: 'Toggle replace' }).tap();
  await twoInView();
  await phoneShot(page, AREA, 'search-replace-keyboard');
  await resize(PHONE);

  // Where to search is folded away; closed again, the button says that it is limited.
  const options = search().getByRole('button', { name: /^Options/ });
  await expectFingerSize(options);
  await options.tap();
  await search().getByRole('radio', { name: SHOP }).tap();
  await expectFieldText(search());
  await shots('search-options', search());
  await options.tap();
  await expect(options).toHaveAccessibleName('Options · on');
  await expect(search().getByText('3 results in 2 files')).toBeVisible();
  await search().getByLabel('Replace with').fill('price');
  await expectFieldText(search());
  for (const name of ['Match case', 'Match whole word', 'Use regular expression', 'Toggle replace', 'Replace all', 'Close search']) await expectFingerSize(search().getByRole('button', { name, exact: true }));
  const one = search().getByRole('button', { name: /^Replace match at line 2, column \d+ of src\/checkout\/cart\.ts/ });
  const whole = search().getByRole('button', { name: 'Replace all in src/checkout/vat.ts' });
  for (const button of [one, whole]) {
    expect(await button.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
    await expectFingerSize(button);
  }
  await search().getByLabel('Replace with').evaluate((el) => (el as HTMLElement).blur());
  await shots('search-replace');

  await one.tap();
  const confirm = page.getByRole('dialog', { name: /^Replace 1 match/ });
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    // Both the old and the new text of the change lie inside the window, whole.
    for (const changed of [confirm.locator('[data-kind="del"]').getByText('oldPrice', { exact: true }), confirm.locator('[data-kind="add"]').getByText('price', { exact: true })]) {
      await expect(changed).toBeInViewport({ ratio: 1 });
    }
    await expectInReach(confirm);
    await phoneShot(page, AREA, 'replace-dialog');
  }
  await confirm.getByRole('button', { name: 'Replace 1 match' }).tap();
  await expect(search().getByText('2 results in 2 files')).toBeVisible();
  expect(readFileSync(file('src/checkout/cart.ts'), 'utf8')).toContain('total = price * 2');

  await whole.tap();
  await confirm.getByRole('button', { name: 'Replace 1 match' }).tap();
  await expect(search().getByText('1 result in 1 file')).toBeVisible();
  expect(readFileSync(file('src/checkout/vat.ts'), 'utf8')).toBe('export const vat = price / 5;\n');
  await search().getByRole('button', { name: 'Replace all', exact: true }).tap();
  await confirm.getByRole('button', { name: 'Replace 1 match' }).tap();
  await expect(search().getByText('No results.')).toBeVisible();

  // A result opens the editor; Back leads to the results, then the phone's Back to the tree.
  await search().getByLabel('Search text').fill('total');
  await search().getByRole('list', { name: 'Matches in src/checkout/cart.ts' }).getByRole('button', { name: /^Line 2/ }).tap();
  await expect(tab('cart.ts')).toHaveAttribute('aria-selected', 'true');
  await expect(search()).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to the search results' }).tap();
  await expect(search().getByText('1 result in 1 file')).toBeVisible();
  await phoneBack();
  await expect(panel()).toBeVisible();
});

test('every tab can be closed, the active one is in view, and unsaved changes still ask', async () => {
  await invoker(page)('settings.update', { patch: { editor: { autoSave: false } } });
  await row('checkout').tap();
  const strip = page.getByRole('tablist', { name: 'Open files' });
  const keep = async () => {
    await page.getByRole('button', { name: 'Tab actions' }).tap();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Keep open' }).tap();
  };
  for (const name of ['vat.ts', 'README.md', 'broken.json']) {
    await row(name).tap();
    await expect(tab(name)).toHaveAttribute('aria-selected', 'true');
    await keep();
    await expect(tab(name)).toBeInViewport({ ratio: 1 });
    await expectFingerSize(strip.getByRole('button', { name: `Close ${name}` }));
    await back().tap();
  }
  await row('vat.ts').tap();
  await expect(tab('vat.ts')).toBeInViewport({ ratio: 1 });
  // Monaco's own input is a pixel under its text.
  await shots('tabs', strip.locator('..'));
  await page.getByRole('button', { name: 'Tab actions' }).tap();
  await expect(page.getByRole('menuitem', { name: 'Close all', exact: true })).toBeVisible();
  await shots('tab-menu', page.getByRole('menu'));
  // The screen's name in the top bar: a tap there does nothing itself.
  await page.touchscreen.tap(55, 22);
  await expect(page.getByRole('menu')).toHaveCount(0);

  // A tab that is not active closes with one tap on its ×.
  const count = await strip.getByRole('tab').count();
  await strip.getByRole('button', { name: 'Close README.md' }).tap();
  await expect(strip.getByRole('tab')).toHaveCount(count - 1);
  await expect(tab('vat.ts')).toHaveAttribute('aria-selected', 'true');

  // The changed file shows its changes; its plain editor is typed in.
  await page.getByRole('group', { name: 'Changes view' }).getByRole('button', { name: 'File' }).tap();
  await code().tap();
  await page.keyboard.type('// typed ');
  await expect(tab('vat.ts')).toHaveAccessibleName(/unsaved changes/);
  await page.getByRole('button', { name: 'Tab actions' }).tap();
  await page.getByRole('menuitem', { name: 'Close all', exact: true }).tap();
  const ask = page.getByRole('dialog', { name: 'Save changes before closing?' });
  await expectInReach(ask);
  await ask.getByRole('button', { name: 'Cancel' }).tap();
  await expect(tab('vat.ts')).toBeVisible();
  await strip.getByRole('button', { name: 'Close vat.ts' }).tap();
  await ask.getByRole('button', { name: "Don't save" }).tap();
  await expect(tab('vat.ts')).toHaveCount(0);
  await page.getByRole('button', { name: 'Tab actions' }).tap();
  await page.getByRole('menuitem', { name: 'Close all', exact: true }).tap();
  // Nothing is open any more: the tree shows by itself.
  await expect(row('vat.ts')).toBeVisible();
  expect(readFileSync(file('src/checkout/vat.ts'), 'utf8')).not.toContain('typed');
});

test('history and problems open as a sheet from the tab bar', async () => {
  await row('broken.json').tap();
  const button = page.getByRole('button', { name: /^File activity/ });
  await expect(button).toHaveAccessibleName(/\d problem/, { timeout: 30_000 });
  await expectFingerSize(button);
  await button.tap();
  const sheet = page.getByRole('dialog', { name: 'File activity' });
  await expect(sheet.getByRole('heading', { name: "This file's history" })).toBeVisible();
  await expect(sheet.getByText('committed on main')).toBeVisible();
  await expect(sheet.getByRole('region', { name: 'Problems' })).toBeVisible();
  await shots('activity', sheet);
  const problem = sheet.getByRole('region', { name: 'Problems' }).getByRole('listitem').first().getByRole('button').first();
  await expectFingerSize(problem);
  await problem.tap();
  await expect(sheet).toHaveCount(0);
  await expect(code()).toBeVisible();

  await button.tap();
  await expect(sheet).toBeVisible();
  // The editor is the first step, the sheet over it the second.
  await phoneBack(2);
  await expect(sheet).toHaveCount(0);
  await expect(tab('broken.json')).toBeVisible();
});

test('the terminal opened from the tree shows, and Terminal hides it again', async () => {
  await back().tap();
  const terminal = page.getByRole('button', { name: 'Terminal', exact: true });
  await terminal.tap();
  await expect(page.getByRole('separator', { name: 'Resize the terminal panel' })).toBeVisible();
  await back().tap();
  await expect(terminal).toHaveAttribute('aria-pressed', 'false');
  await terminal.tap();
  await expect(page.getByRole('separator', { name: 'Resize the terminal panel' })).toBeVisible();
  await terminal.tap();
  await expect(page.getByRole('separator', { name: 'Resize the terminal panel' })).toHaveCount(0);
  expect(ctx.consoleErrors).toEqual([]);
});
