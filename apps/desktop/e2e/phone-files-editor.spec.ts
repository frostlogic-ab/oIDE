import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { gitIn, invoker } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, goToScreen, middleOf, phoneShot, touch } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * An open file on a phone (wiki screen-files.md › An open file on a phone), by tapping only: change a word, undo and save; the
 * selection toolbar; a diff in one column although Split is saved; Markdown; an image zoomed, cropped, resized and saved;
 * the terminal panel. The browser says it is Chrome on Android: Monaco selects a word on a double tap only on a phone.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
const KEYBOARD_HEIGHT = 420;
const AREA = 'files-editor';
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

const SHOP = 'storefront';
const CART = `export const price = 10;

/** What the customer pays for the whole cart, with the discount taken off and the tax of the country put on top of it. */
export function total(count: number, discount: number): number {
  return Math.round((count * price - discount) * 1.25);
}
`;
const README = `# Storefront\n\nThe shop and its cart.\n\n- Prices are in euro\n- Tax is added at the end\n\n\`\`\`ts\ntotal(3, 5);\n\`\`\`\n`;

let root: string;
let ctx: LaunchedWebApp;
let page: Page;

test.describe.configure({ mode: 'serial', timeout: 60_000 });

const file = (path: string) => join(root, SHOP, path);
const saved = (path: string) => readFileSync(file(path), 'utf8');

test.beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'oide-e2e-files-editor-')));
  const repo = join(root, SHOP);
  mkdirSync(repo);
  writeFileSync(file('cart.ts'), CART);
  writeFileSync(file('README.md'), README);
  writeFileSync(file('logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" fill="#7FC8A9"/></svg>\n');
  writeFileSync(file('tax.ts'), 'export const tax = 0.2;\nexport const country = "SE";\n');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const git = gitIn(repo);
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('add', '-A');
  git('commit', '-q', '-m', 'The first files');
  writeFileSync(file('tax.ts'), 'export const tax = 0.25; // the rate of the country the parcel goes to, not of the shop\nexport const country = "SE";\n');

  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: root, OIDE_WEB_START_PATH: root }, { phone: true, browserArgs: [`--user-agent=${ANDROID}`] });
  page = ctx.page;
  page.setDefaultTimeout(10_000);
  const png = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 1200, height: 900 });
    const c = canvas.getContext('2d')!;
    const sky = c.createLinearGradient(0, 0, 1200, 900);
    sky.addColorStop(0, '#7AA2F7');
    sky.addColorStop(1, '#F2C078');
    c.fillStyle = sky;
    c.fillRect(0, 0, 1200, 900);
    c.fillStyle = '#7FC8A9';
    c.beginPath();
    c.arc(600, 450, 260, 0, 7);
    c.fill();
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  writeFileSync(file('photo.png'), Buffer.from(png, 'base64'));

  const invoke = invoker(page);
  const opened = invoke('projects.open', {});
  await page.getByRole('list', { name: 'Folder contents' }).getByRole('button', { name: SHOP }).tap();
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  await opened;
  await invoke('settings.update', { patch: { editor: { autoSave: false } } });
  await goToScreen(page, 'Files');
});
test.afterAll(async () => {
  await ctx?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const main = () => page.locator('main');
const bar = () => page.getByLabel('File status', { exact: true });
const button = (name: string) => bar().getByRole('button', { name, exact: true });
const editor = () => page.getByTestId('monaco-host');
const lines = () => editor().locator('.view-lines');
const diff = () => page.getByTestId('monaco-diff-host');
const word = (text: string, scope = lines()) => scope.locator('span:not(:has(span))', { hasText: text }).first();
const toolbar = () => page.getByRole('toolbar', { name: 'Selection actions' });
const width = (l: Locator) => l.evaluate((el) => el.getBoundingClientRect().width);
const height = (l: Locator) => l.evaluate((el) => el.getBoundingClientRect().height);

async function resize(size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await expect.poll(() => page.locator('#root').evaluate((el) => el.getBoundingClientRect().height)).toBe(size.height);
}

async function open(name: string): Promise<void> {
  const back = page.getByRole('button', { name: /^Back to the/ });
  if (await back.isVisible()) await back.tap();
  await page.getByRole('treeitem', { name: new RegExp(`^${name.replace('.', '\\.')}`) }).tap();
  await expect(page.getByRole('tab', { name: new RegExp(`^${name}`) })).toHaveAttribute('aria-selected', 'true');
}

/** Two quick taps on the middle of a word: Monaco selects it. */
async function doubleTap(target: Locator): Promise<void> {
  // Later than the last tap by more than Monaco counts as one double tap.
  await page.waitForTimeout(450);
  const at = await middleOf(target);
  await page.touchscreen.tap(at.x, at.y);
  await page.touchscreen.tap(at.x, at.y);
}

async function expectNotZoomed(): Promise<void> {
  expect(await page.evaluate(() => [visualViewport!.scale, document.documentElement.scrollWidth <= innerWidth])).toEqual([1, true]);
}

async function shots(name: string, scope: Page | Locator = main()): Promise<void> {
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await expectInReach(scope);
    await phoneShot(page, AREA, name);
  }
}

for (const size of [PHONE, SMALL_PHONE]) {
  test(`change a word, undo it and save it, ${size.width}px`, async () => {
    await resize(size);
    await open('cart.ts');
    await expect(lines()).toContainText('customer');
    // The long line wraps, and nothing takes room beside the text.
    await expect(editor().locator('.minimap')).toBeHidden();
    expect(await lines().evaluate((el) => el.scrollWidth <= el.closest('.monaco-editor')!.clientWidth)).toBe(true);
    expect(await lines().evaluate((el) => parseFloat(getComputedStyle(el.querySelector('.view-line')!).fontSize))).toBeGreaterThanOrEqual(16);
    for (const name of ['Undo', 'Find in this file', 'Save']) await expectFingerSize(button(name));
    await expect(button('Undo')).toBeDisabled();
    await expect(button('Save')).toBeDisabled();
    await expectInReach(main());
    await phoneShot(page, AREA, 'code');

    await doubleTap(word('discount'));
    await expect(toolbar()).toBeInViewport({ ratio: 1 });
    await resize({ ...size, height: KEYBOARD_HEIGHT });
    // It opened with the keyboard, and stays in the lower window.
    await expect(toolbar()).toBeInViewport({ ratio: 1 });
    await page.keyboard.type('rebate');
    await expect(lines()).toContainText('rebate');
    await expect(toolbar()).toHaveCount(0);
    await expectInReach(main());
    await phoneShot(page, AREA, 'edit-keyboard');
    await button('Undo').tap();
    await expect(lines()).not.toContainText('rebate');
    await doubleTap(word('discount'));
    await page.keyboard.type(`sale${size.width}`);
    expect(saved('cart.ts')).not.toContain(`sale${size.width}`);
    await button('Save').tap();
    await expect.poll(() => saved('cart.ts')).toContain(`sale${size.width}`);
    await expect(button('Save')).toBeDisabled();
    await expectNotZoomed();
    writeFileSync(file('cart.ts'), CART);
    await resize(size);
    await page.getByRole('button', { name: 'Close cart.ts' }).tap();
  });
}

test('Find opens in the window, with text an iPhone does not zoom for', async () => {
  await resize(SMALL_PHONE);
  await open('cart.ts');
  await button('Find in this file').tap();
  const field = editor().getByRole('textbox', { name: 'Find' });
  await expect(field).toBeFocused();
  await page.keyboard.type('count');
  await expect(editor().locator('.find-widget')).toBeInViewport({ ratio: 1 });
  expect(await field.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  for (const name of [/^Next Match/, /^Previous Match/, /^Close/]) await expectFingerSize(editor().locator('.find-widget').getByRole('button', { name }));
  await phoneShot(page, AREA, 'find');
  await editor().locator('.find-widget').getByRole('button', { name: /^Close/ }).tap();
  await expect(editor().locator('.find-widget')).not.toHaveClass(/visible/);
});

test('the selection toolbar is on the screen for a word at the right edge, and asks about it', async () => {
  await open('cart.ts');
  await expect(lines()).toContainText('customer');
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    // The last letters of the line that ends farthest to the right.
    const lastLetters = () =>
      lines().evaluate((el) => {
        const ends = [...el.querySelectorAll('.view-line')].flatMap((line) => {
          const text = [...line.querySelectorAll('span:not(:has(span))')].at(-1)?.firstChild;
          const end = text?.textContent?.trimEnd().length ?? 0;
          if (!text || end < 2 || !/\w\w$/.test(text.textContent!.slice(0, end))) return [];
          const range = document.createRange();
          range.setStart(text, end - 2);
          range.setEnd(text, end - 1);
          const r = range.getBoundingClientRect();
          return [{ x: r.left + r.width / 2, y: r.top + r.height / 2 }];
        });
        return ends.sort((a, b) => b.x - a.x)[0] ?? { x: 0, y: 0 };
      });
    await expect.poll(async () => (await lastLetters()).x).toBeGreaterThan(size.width - 60);
    const last = await lastLetters();
    await page.waitForTimeout(450);
    await page.touchscreen.tap(last.x, last.y);
    await page.touchscreen.tap(last.x, last.y);
    await expect(toolbar()).toBeInViewport({ ratio: 1 });
    await expectFingerSize(toolbar().getByRole('button').first());
    const at = (await toolbar().boundingBox())!;
    expect(at.y - last.y, 'clear of the menu a phone shows on the selection').toBeGreaterThan(100);
    await phoneShot(page, AREA, 'selection');
  }
  await toolbar().getByRole('button', { name: 'Ask an agent about this' }).tap();
  await expect(page.getByText(/cart\.ts:\d/).first()).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: /^(Close|Cancel)/ }).first().tap();
  await goToScreen(page, 'Files');
});

test('a diff has one column although Split is saved, and side by side in a wide window', async () => {
  await page.evaluate(() => localStorage.setItem('oide.files.diffLayout', 'split'));
  await page.reload();
  await goToScreen(page, 'Files');
  await open('tax.ts');
  await expect(diff()).toContainText('0.25');
  await expect(diff()).toContainText('0.2;');
  await expect(diff().locator('.monaco-diff-editor')).not.toHaveClass(/side-by-side/);
  await expect(button('Split')).toHaveCount(0);
  await expect(button('Unified')).toHaveAttribute('aria-pressed', 'true');
  for (const name of ['File', 'Unified', 'Ask an agent about this']) await expectFingerSize(button(name));
  await shots('diff');

  // File and back to the changes keeps the choice for wide windows; so does an edit.
  await button('File').tap();
  await expect(editor()).toBeVisible();
  await button('Unified').tap();
  await page.touchscreen.tap(...(Object.values(await middleOf(word('country', diff().locator('.editor.modified .view-lines:not(.line-delete)')))) as [number, number]));
  await page.keyboard.type('x');
  await expect(button('Undo')).toBeEnabled();
  await button('Undo').tap();
  expect(await page.evaluate(() => localStorage.getItem('oide.files.diffLayout'))).toBe('split');
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(diff().locator('.monaco-diff-editor')).toHaveClass(/side-by-side/);
  await expect(button('Split')).toHaveAttribute('aria-pressed', 'true');
  await phoneShot(page, AREA, 'diff-wide');
  await resize(PHONE);
  await expect(diff().locator('.monaco-diff-editor')).not.toHaveClass(/side-by-side/);

  await button('Ask an agent about this').tap();
  await expect(page.getByText('tax.ts').first()).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: /^(Close|Cancel)/ }).first().tap();
  await goToScreen(page, 'Files');
});

test('Markdown shows its page or its source', async () => {
  await open('README.md');
  const preview = page.getByTestId('markdown-preview');
  await expect(preview).toBeVisible();
  await expect(editor()).toBeHidden();
  await shots('markdown');
  await button('Edit').tap();
  await expect(preview).toHaveCount(0);
  await expect.poll(() => width(editor())).toBe(PHONE.width);
  await shots('markdown-edit');
  await button('Preview').tap();
  await expect(preview).toBeVisible();
});

test('an SVG shows its image or its source, and the image keeps half of the screen over its tools', async () => {
  await open('logo.svg');
  await main().getByRole('button', { name: 'Edit image' }).tap();
  expect(await height(page.getByTestId('image-stage'))).toBeGreaterThanOrEqual(PHONE.height / 2);
  await shots('svg-tools');
  await button('Edit').tap();
  await expect(page.getByTestId('image-view')).toHaveCount(0);
  await expect(lines()).toContainText('viewBox');
});

test('an image is zoomed with two fingers, cropped, resized and saved', async () => {
  await open('photo.png');
  const zoom = page.getByLabel('Zoom', { exact: true });
  const stage = page.getByTestId('image-stage');
  await expect(page.getByTestId('image-size')).toHaveText('1200 × 900');
  for (const name of ['Zoom in', 'Zoom out', 'Fit', '100%', 'Edit image']) await expectFingerSize(main().getByRole('button', { name, exact: true }));
  await shots('image');
  const before = parseInt((await zoom.textContent())!, 10);
  const mid = await middleOf(stage);
  const cdp = await page.context().newCDPSession(page);
  const fingers = (type: 'touchStart' | 'touchMove' | 'touchEnd', apart: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: mid.x - apart, y: mid.y, id: 0 }, { x: mid.x + apart, y: mid.y, id: 1 }] });
  await fingers('touchStart', 40);
  for (const apart of [60, 80, 100, 120]) await fingers('touchMove', apart);
  await fingers('touchEnd', 0);
  await expect.poll(async () => parseInt((await zoom.textContent())!, 10)).toBeGreaterThan(before * 2.5);
  await expectNotZoomed();
  // The middle of the image stayed between the fingers.
  const image = await middleOf(page.getByRole('img', { name: 'photo.png' }));
  expect(Math.hypot(image.x - mid.x, image.y - mid.y)).toBeLessThan(8);
  await phoneShot(page, AREA, 'image-zoomed');
  await main().getByRole('button', { name: 'Fit', exact: true }).tap();

  await main().getByRole('button', { name: 'Edit image' }).tap();
  const tools = page.getByRole('complementary', { name: 'Image tools' });
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    expect(await height(stage)).toBeGreaterThanOrEqual(size.height / 2);
    await expectFieldText(tools);
  }
  await tools.getByRole('button', { name: 'Crop', exact: true }).tap();
  await expect(tools.getByLabel('W', { exact: true })).toHaveValue('1200');
  await shots('image-crop');
  // From 20px inside the corner: the corner moves as far as the finger, it does not jump to it.
  const b = (await page.getByRole('img', { name: 'photo.png' }).boundingBox())!;
  const from = { x: b.x + b.width - 20, y: b.y + b.height - 20 };
  await touch(page, from, { path: [0.25, 0.5, 0.75, 1].map((t) => ({ x: from.x - (b.width / 2) * t, y: from.y - (b.height / 3) * t })), holdMs: 60 });
  await expect.poll(async () => Math.abs(Number(await tools.getByLabel('W', { exact: true }).inputValue()) - 600)).toBeLessThan(12);
  expect(Math.abs(Number(await tools.getByLabel('H', { exact: true }).inputValue()) - 600)).toBeLessThan(12);
  await phoneShot(page, AREA, 'image-cropped');
  // A tap beside the crop leaves it.
  await page.touchscreen.tap(b.x + b.width - 30, b.y + b.height - 12);
  expect(Math.abs(Number(await tools.getByLabel('W', { exact: true }).inputValue()) - 600)).toBeLessThan(12);

  await tools.getByRole('radio', { name: 'Resize' }).tap();
  await tools.getByLabel('Width').fill('300');
  await shots('image-resize');
  await resize({ ...PHONE, height: KEYBOARD_HEIGHT });
  await expect(tools.getByLabel('Width')).toBeInViewport({ ratio: 1 });
  await phoneShot(page, AREA, 'image-resize-keyboard');
  await resize(PHONE);
  await tools.getByRole('radio', { name: 'Format' }).tap();
  await shots('image-format');
  await tools.getByRole('radio', { name: 'Save' }).tap();
  await shots('image-save');
  await tools.getByRole('button', { name: 'Save copy' }).tap();
  await expect(page.getByRole('tab', { name: /^photo-edited\.png/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('image-size')).toHaveText(/^300 × /);
});

test('the terminal panel is made taller, takes the full height, and closes', async () => {
  await open('cart.ts');
  await page.getByRole('button', { name: 'Terminal', exact: true }).tap();
  const handle = page.getByRole('separator', { name: 'Resize the terminal panel' });
  const panel = handle.locator('xpath=../..');
  await expectFingerSize(handle);
  await expect(panel.locator('.xterm')).toBeVisible();
  const low = await height(panel);
  const at = await middleOf(handle);
  await touch(page, at, { path: [40, 80, 120, 160].map((up) => ({ x: at.x, y: at.y - up })), holdMs: 60 });
  await expect.poll(async () => Math.round((await height(panel)) - low)).toBe(160);
  await shots('terminal');

  const full = panel.getByRole('button', { name: 'Full height' });
  await expectFingerSize(full);
  await full.tap();
  await expect.poll(async () => (await height(panel)) === (await height(main()))).toBe(true);
  await phoneShot(page, AREA, 'terminal-full');
  await resize({ ...PHONE, height: KEYBOARD_HEIGHT });
  await phoneShot(page, AREA, 'terminal-full-keyboard');
  await resize(PHONE);
  // The phone's own Back leaves the full height, not Files.
  await expect.poll(() => page.evaluate(() => (history.state as { oideBackSteps?: number } | null)?.oideBackSteps ?? 0)).toBe(2);
  await page.goBack();
  await expect.poll(async () => Math.round((await height(panel)) - low)).toBe(160);
  await panel.getByRole('button', { name: 'Hide the terminal panel' }).tap();
  await expect(handle).toHaveCount(0);
  await expect(lines()).toBeVisible();
  expect(ctx.consoleErrors).toEqual([]);
});
