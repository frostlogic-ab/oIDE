import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type FrameLocator, type Locator, type Page } from '@playwright/test';
import type { ArtifactMeta } from '@oide/protocol';
import { invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, middleOf, phoneShot, touch } from './phone';
import { PHONE as DEVICE, launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * A design on a phone (wiki screen-artifacts.md › A design on a phone), by finger only on the built web server: an
 * element chosen, commented on and the comments sent, its colour and text changed with it in view, Layers, the canvas
 * moved and zoomed, the variations. The last test looks at a wide window with a mouse.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
/** With the on-screen keyboard open. */
const KEYBOARD = { width: 390, height: 420 };
const AREA = 'design';
const TITLE = 'Pricing page';

const html = (title: string, colour: string) => `<!doctype html>
<html>
<head><meta name="viewport" content="width=device-width"><style>body{margin:0;font:16px sans-serif;background:${colour};color:#fff}section{padding:24px;min-height:260px}</style></head>
<body>
<section id="top"><h1>${title}</h1><p>Three plans for every team.</p></section>
<section id="plans"><h2>Plans</h2><p>Start free, pay when you grow.</p></section>
<section id="questions"><h2>Questions</h2><p>Everything people ask first.</p></section>
<section id="last"><h2>Start today</h2><button>Choose a plan</button></section>
</body>
</html>
`;

let ctx: LaunchedWebApp;
let page: Page;
let repo: string;
let files: string;
let designId: string;

test.describe.configure({ timeout: 90_000 });

const invoke = (command: string, input?: unknown) => invoker(page)(command, input);
const view = () => page.getByRole('region', { name: `${TITLE} (open)` });
const frame = (): FrameLocator => view().frameLocator('iframe').first();
const tool = (name: string) => view().getByRole('button', { name, exact: true });
const mode = (name: string) => page.getByRole('radiogroup', { name: 'View' }).getByRole('radio', { name, exact: true });
const part = (name: RegExp) => page.getByRole('radiogroup', { name: 'Part of the artifact' }).getByRole('radio', { name });
const form = () => page.getByRole('form', { name: 'Comment on the preview' }).or(page.getByRole('dialog', { name: 'Comment on the preview' }));
const design = () => page.getByRole('complementary', { name: 'Design' });
const layers = () => page.getByRole('complementary', { name: 'Layers' });
const canvas = () => page.getByTestId('design-canvas');
const saved = async () => ((await invoke('artifacts.readFile', { id: designId, path: 'index.html' })) as { data: string }).data;

async function openDesign(): Promise<void> {
  await primaryNav(page).getByRole('button', { name: 'Artifacts' }).or(primaryNav(page).getByRole('link', { name: 'Artifacts' })).first().click();
  await page.getByRole('tabpanel', { name: 'Artifacts' }).locator('button[aria-pressed]').filter({ hasText: TITLE }).dblclick();
  await expect(view()).toBeVisible();
}

/** Two fingers go down around `at`, `from` px apart, end `to` px apart and lift. */
async function pinch(at: { x: number; y: number }, from: number, to: number): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const points = (apart: number) => [{ x: at.x - apart / 2, y: at.y, id: 0 }, { x: at.x + apart / 2, y: at.y, id: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(from) });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: points(from + ((to - from) * i) / 8) });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** What a finger can press in the open artifact and cannot see: its opacity, or a box's around it, is 0. */
async function expectNothingInvisible(): Promise<void> {
  const hidden = await view().evaluate((root) =>
    [...root.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [role="button"], [role="separator"], [tabindex="0"]')]
      .filter((el) => {
        let seen = 1;
        for (let box: Element | null = el; box; box = box.parentElement) seen *= Number(getComputedStyle(box).opacity);
        const r = el.getBoundingClientRect();
        if (seen > 0.05 || r.width <= 1 || r.height <= 1) return false;
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      })
      .map((el) => el.getAttribute('aria-label') ?? el.outerHTML.slice(0, 120)),
  );
  expect(hidden, 'invisible controls that take a tap').toEqual([]);
}

/** The element lies wholly in the part of the preview above `cover`. */
async function expectAbove(element: Locator, cover: Locator): Promise<void> {
  await expect
    .poll(async () => {
      const [e, c, f] = [await element.boundingBox(), await cover.boundingBox(), await view().locator('iframe').first().boundingBox()];
      return !!e && !!c && !!f && e.y >= f.y - 1 && e.y + e.height <= c.y + 1;
    })
    .toBe(true);
}

/** Where an element of the first canvas frame is in the window: Playwright does not count the canvas's zoom. */
async function onCanvas(element: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = (await canvas().locator('iframe').first().boundingBox())!;
  const r = await element.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height, page: window.innerWidth };
  });
  const scale = box.width / r.page;
  return { x: box.x + r.x * scale, y: box.y + r.y * scale, width: r.width * scale, height: r.height * scale };
}

async function tapOnCanvas(element: Locator): Promise<void> {
  const r = await onCanvas(element);
  await page.touchscreen.tap(r.x + Math.min(r.width, 40) / 2, r.y + r.height / 2);
}

/** As `expectAbove`, for an element of the first canvas frame. */
async function expectAboveOnCanvas(element: Locator, cover: Locator): Promise<void> {
  await expect
    .poll(async () => {
      const [e, c, box] = [await onCanvas(element), await cover.boundingBox(), await canvas().boundingBox()];
      return !!c && !!box && e.y >= box.y - 1 && e.y + e.height <= c.y + 1;
    })
    .toBe(true);
}

/** Nothing lies outside the window, nothing scrolls the page sideways, nothing invisible takes a tap; and a picture. */
async function look(name: string, { reach = true } = {}): Promise<void> {
  await page.getByRole('button', { name: /^Dismiss: / }).evaluateAll((buttons) => buttons.forEach((b) => (b as HTMLElement).click()));
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  if (reach) await expectInReach(view());
  await expectNothingInvisible();
  await phoneShot(page, AREA, name);
}

async function atBothSizes(name: string, how?: { reach: boolean }): Promise<void> {
  for (const size of [SMALL_PHONE, PHONE]) {
    await page.setViewportSize(size);
    await page.waitForTimeout(400);
    await look(name, how);
  }
}

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-phone-design-');
  files = mkdtempSync(join(tmpdir(), 'oide-e2e-phone-design-files-'));
  const script = join(files, 'script.json');
  writeFileSync(script, JSON.stringify({ turns: [], otherwise: 'I changed both parts.' }));
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo }, { phone: true });
  page = ctx.page;
  page.setDefaultTimeout(20_000);
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  const projectId = ((await opened) as { id: string }).id;
  // Extra CLI flags ask the person first (SEC-07).
  const flags = invoke('settings.update', { patch: { claude: { defaultMode: 'default', extraFlags: `--fake-scenario script --fake-script ${script}`.split('\\').join('/') } } });
  await page.getByRole('dialog').getByRole('button').last().tap();
  await flags;
  const made = (await invoke('artifacts.create', { title: TITLE, kind: 'design', projectId, location: 'app-data', content: html('Pricing', '#1b3a57') })) as ArtifactMeta;
  designId = made.id;
  await invoke('artifacts.writeFiles', {
    id: designId,
    files: [
      { path: 'variants/bold/index.html', encoding: 'utf8', data: html('Bold plans', '#4a2f5e') },
      { path: 'variants/bold/README.md', encoding: 'utf8', data: '# Bold\n\nHuge type, one loud headline.\n' },
      { path: 'variants/calm/index.html', encoding: 'utf8', data: html('Calm plans', '#2f4a3a') },
    ],
    note: 'Two variations',
    baseVersion: 1,
  });
  // One device pixel per CSS pixel: Chromium's emulation of a denser screen lays a frame from another origin out at half
  // its size, which a real phone does not.
  const context = await page.context().browser()!.newContext({ ...DEVICE, deviceScaleFactor: 1 });
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (err) => ctx.consoleErrors.push(String(err)));
  await page.goto(ctx.url);
  await openDesign();
  await expect(frame().getByRole('heading', { name: 'Pricing' })).toBeVisible();
});

test.afterAll(async () => {
  await ctx?.close();
  for (const dir of [repo, files]) if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

test.beforeEach(() => page.setViewportSize(PHONE));

test('the preview tools fit a phone; the size is a select', async () => {
  await atBothSizes('preview');
  const size = view().getByRole('combobox', { name: 'Size' });
  await expectFieldText(view());
  for (const name of ['Files', 'Layers', 'Select', 'Comment', 'More preview tools']) await expectFingerSize(tool(name));
  await size.selectOption('tablet');
  await look('preview-tablet');
  await size.selectOption('fit');
  await tool('More preview tools').tap();
  for (const name of [/Landscape/, /Check/, /Insert/]) await expect(page.getByRole('menuitem', { name }).first()).toBeVisible();
  await phoneShot(page, AREA, 'preview-more');
  await page.keyboard.press('Escape');
});

test('an element is commented on, with the form above the keyboard, and the comments go to the agent', async () => {
  await tool('Comment').tap();
  const button = frame().getByRole('button', { name: 'Choose a plan' });
  await button.scrollIntoViewIfNeeded();
  await button.tap();
  const field = page.getByLabel('What should change here?');
  await expect(field).toBeVisible();
  // The page's own file, not the address the web server gives it.
  await expect(page.locator('[data-comment-form]')).toContainText('index.html');
  await expect(page.locator('[data-comment-form]')).not.toContainText('_frame');
  await expectAbove(button, page.locator('[data-comment-form]'));
  await field.tap();
  for (const size of [KEYBOARD, SMALL_PHONE, PHONE]) {
    await page.setViewportSize(size);
    await page.waitForTimeout(400);
    await expect(field).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeInViewport({ ratio: 1 });
    await expectAbove(button, page.locator('[data-comment-form]'));
    if (size === KEYBOARD) await field.fill('Say what happens next.');
    await look('comment');
  }
  await expectFingerSize(page.getByRole('button', { name: 'Add', exact: true }));
  await page.getByRole('button', { name: 'Add', exact: true }).tap();
  await expect(field).toHaveCount(0);
  // Its pin takes a finger.
  const pin = frame().locator('[data-oide-picker]').getByText('1', { exact: true });
  await expect(pin).toBeVisible();
  const box = (await pin.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);

  await frame().getByRole('heading', { name: 'Start today' }).tap();
  await field.fill('Shorter.');
  await page.getByRole('button', { name: 'Add', exact: true }).tap();
  await atBothSizes('comments-waiting');
  await view().getByRole('button', { name: '2 comments to send' }).tap();
  const tray = page.getByRole('region', { name: 'Feedback' });
  await expect(tray.getByText('Say what happens next.')).toBeVisible();
  await atBothSizes('comments-tray');
  await tray.getByRole('button', { name: 'Send 2 to agent' }).tap();
  await expect(page.getByRole('complementary', { name: 'Agent' }).getByText('I changed both parts.').first()).toBeVisible();
  await expect(tray.getByText('Say what happens next.')).toHaveCount(0);
  await part(/^Design$/).tap();
  await tool('Comment').tap();
});

test('a colour and a text of an element are changed with the element in view', async () => {
  await tool('Select').tap();
  const heading = frame().getByRole('heading', { name: 'Start today' });
  await heading.scrollIntoViewIfNeeded();
  await heading.tap();
  await expect(design()).toBeVisible();
  // About half of the preview's room, the chosen element above it.
  await expectAbove(heading, design());
  await atBothSizes('design-sheet');
  await expectAbove(heading, design());
  const top = (await design().boundingBox())!.y;
  expect(top).toBeGreaterThan(PHONE.height * 0.35);
  expect(top).toBeLessThan(PHONE.height * 0.65);

  const hex = design().getByLabel('Text colour: hex', { exact: true });
  await hex.tap();
  await expectFieldText(design());
  await page.setViewportSize(KEYBOARD);
  await expect(hex).toBeInViewport({ ratio: 1 });
  await hex.fill('F2C078');
  await phoneShot(page, AREA, 'design-colour');
  await page.keyboard.press('Enter');
  await expect.poll(() => heading.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(242, 192, 120)');
  await page.setViewportSize(PHONE);
  await expectAbove(heading, design());

  await design().getByRole('button', { name: 'Edit text' }).tap();
  const text = frame().locator('h2[contenteditable]');
  await expect(text).toBeFocused();
  await expectAbove(text, page.getByRole('navigation', { name: 'Primary' }));
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Start this week');
  await phoneShot(page, AREA, 'design-text');
  await page.keyboard.press('Enter');
  await expect(frame().getByRole('heading', { name: 'Start this week' })).toBeVisible();
  if (!(await design().isVisible())) await view().getByRole('button', { name: 'Design', exact: true }).tap();
  await design().getByRole('button', { name: 'Save', exact: true }).tap();
  await expect.poll(saved).toContain('Start this week</h2>');
  expect(await saved()).toContain('color: #F2C078');
  // The saved page loads: the sheet makes room for it. The browser's Back closes the sheet, not the artifact.
  await expect(design()).toBeHidden();
  await frame().getByRole('heading', { name: 'Start this week' }).tap();
  await expect(design()).toBeVisible();
  await page.goBack();
  await expect(design()).toBeHidden();
  await expect(view()).toBeVisible();
});

test('Layers is the other sheet: one at a time, its buttons in sight', async () => {
  await tool('Layers').tap();
  await expect(layers()).toBeVisible();
  await expect(design()).toBeHidden();
  const row = layers().getByRole('treeitem').filter({ hasText: 'Plans' }).last();
  await row.scrollIntoViewIfNeeded();
  await row.tap();
  await expectAbove(frame().getByRole('heading', { name: 'Plans' }), layers());
  await atBothSizes('layers');
  const eye = layers().getByRole('button', { name: /^Hide .* in preview$/ }).first();
  const more = layers().getByRole('button', { name: /^(More )?[Aa]ctions/ }).first();
  for (const b of [eye, more]) {
    await expect(b).toHaveCSS('opacity', '1');
    await expectFingerSize(b);
  }
  await layers().getByRole('button', { name: 'Design', exact: true }).tap();
  await expect(design()).toBeVisible();
  await expect(layers()).toBeHidden();
  await design().getByRole('button', { name: 'Close Design' }).tap();
  await expect(design()).toBeHidden();
});

test('one finger moves the canvas, two zoom it, and an edge tapped keeps its frame', async () => {
  await mode('Canvas').tap();
  await expect(canvas()).toBeVisible();
  const labels = canvas().locator('[data-frame-label]');
  await expect(labels.first()).toBeVisible();
  await atBothSizes('canvas');
  const count = await labels.count();
  const label = labels.first();
  const at = async () => (await label.boundingBox())!;
  const zoom = async () => Number(/(\d+)%/.exec((await view().getByRole('button', { name: /Zoom/ }).or(view().getByRole('button', { name: /^\d+%/ })).first().innerText()) ?? '')![1]);
  const middle = await middleOf(canvas());

  const before = await at();
  await touch(page, middle, { path: Array.from({ length: 8 }, (_, i) => ({ x: middle.x - (i + 1) * 5, y: middle.y + (i + 1) * 10 })), holdMs: 100 });
  await expect.poll(async () => Math.round((await at()).y - before.y)).toBeGreaterThan(60);
  // From a label too: a finger never moves the frame.
  const from = { x: (await at()).x + 60, y: (await at()).y + 20 };
  const moved = await at();
  await touch(page, from, { path: Array.from({ length: 8 }, (_, i) => ({ x: from.x, y: from.y - (i + 1) * 10 })), holdMs: 100 });
  await expect.poll(async () => Math.round(moved.y - (await at()).y)).toBeGreaterThan(60);

  const small = await zoom();
  await pinch(middle, 80, 240);
  await expect.poll(zoom).toBeGreaterThan(small * 2);
  // One finger brings the frames beside the window back: they are not lost.
  await look('canvas-zoomed', { reach: false });
  await pinch(middle, 240, 80);
  await expect.poll(zoom).toBeLessThan(small * 1.5);

  // Along the top and right edges of every frame there was a button nobody saw.
  await expect(canvas().getByRole('button', { name: /^Remove / })).toHaveCount(0);
  for (let i = 0; i < count; i++) {
    const b = await labels.nth(i).boundingBox();
    if (!b) continue;
    const c = (await canvas().boundingBox())!;
    for (const p of [{ x: b.x + b.width - 6, y: b.y + b.height / 2 }, { x: b.x + b.width - 2, y: b.y + b.height + 8 }]) {
      if (p.x < c.x + 2 || p.x > c.x + c.width - 2 || p.y < c.y + 2 || p.y > c.y + c.height - 2) continue;
      await page.touchscreen.tap(p.x, p.y);
    }
  }
  await expect(labels).toHaveCount(count);
  const menu = canvas().getByRole('button', { name: /^Frame options for / }).first();
  await expectFingerSize(menu);
  await menu.tap();
  await expect(page.getByRole('menuitem', { name: 'Open in Preview' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Remove/ })).toBeVisible();
  await phoneShot(page, AREA, 'canvas-frame-menu');
  await page.keyboard.press('Escape');
});

test('on the canvas an element is commented on and inspected by a tap', async () => {
  await mode('Canvas').tap();
  await tool('Comment').tap();
  const heading = canvas().locator('iframe').first().contentFrame().getByRole('heading', { name: 'Plans' });
  await tapOnCanvas(heading);
  const field = page.getByLabel('What should change here?');
  await expect(field).toBeVisible();
  await expectAboveOnCanvas(heading, page.locator('[data-comment-form]'));
  await field.fill('A price beside each plan.');
  await atBothSizes('canvas-comment');
  await page.getByRole('button', { name: 'Add', exact: true }).tap();
  await expect(view().getByRole('button', { name: '1 comment to send' })).toBeVisible();

  // A pin takes the tap where it lies: it opens its comment.
  await tapOnCanvas(heading);
  await expect(part(/^Agent/)).toBeChecked();
  await expect(page.getByRole('region', { name: 'Feedback' }).getByText('A price beside each plan.')).toBeInViewport();
  await part(/^Design$/).tap();

  await tool('Select').tap();
  const other = canvas().locator('iframe').first().contentFrame().getByRole('heading', { name: 'Questions' });
  await tapOnCanvas(other);
  await expect(design()).toBeVisible();
  await expectAboveOnCanvas(other, design());
  // The frames behind the sheet come back with the canvas.
  await atBothSizes('canvas-design', { reach: false });
  await design().getByRole('button', { name: 'Close Design' }).tap();
});

test('the variations are one below the other', async () => {
  await mode('Variations').tap();
  const items = view().getByRole('list', { name: 'Variations' }).getByRole('listitem');
  await expect(items).toHaveCount(2);
  await atBothSizes('variations');
  const boxes = [await view().getByRole('region', { name: 'Current page' }).boundingBox(), ...(await Promise.all((await items.all()).map((i) => i.boundingBox())))].map((b) => b!);
  for (const [i, b] of boxes.entries()) {
    expect(b.width).toBeGreaterThan(PHONE.width - 40);
    if (i) expect(b.y).toBeGreaterThanOrEqual(boxes[i - 1]!.y + boxes[i - 1]!.height);
  }
  for (const b of await items.first().getByRole('button').all()) await expectFingerSize(b);
});

test('a wide window with a mouse has its panels beside the preview and its own buttons', async () => {
  const context = await page.context().browser()!.newContext({ viewport: { width: 1280, height: 800 } });
  const phone = page;
  page = await context.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(ctx.url);
  await openDesign();
  await expect(view().getByRole('radiogroup', { name: 'Size' })).toBeVisible();
  await expect(tool('More preview tools')).toHaveCount(0);
  await tool('Select').click();
  await tool('Layers').click();
  const [d, l, f] = [await design().boundingBox(), await layers().boundingBox(), await view().locator('iframe').first().boundingBox()].map((b) => b!);
  expect(d!.x).toBeGreaterThanOrEqual(f!.x + f!.width - 1);
  expect(l!.x + l!.width).toBeLessThanOrEqual(f!.x + 1);
  await phoneShot(page, AREA, 'wide-preview');
  await mode('Canvas').click();
  const label = canvas().locator('[data-frame-label]').first();
  const remove = label.getByRole('button', { name: /^Remove / });
  await expect(remove).toBeAttached();
  // Seen, and pressed, only with the pointer over the label.
  await expect(remove.locator('..')).toHaveCSS('opacity', '0');
  await label.hover();
  await expect(remove.locator('..')).toHaveCSS('opacity', '1');
  await expect(canvas().getByRole('separator').first()).toBeAttached();
  await phoneShot(page, AREA, 'wide-canvas');
  await context.close();
  page = phone;
});

test('no console errors', () => {
  expect(ctx.consoleErrors.filter((m) => !/Content Security Policy|unload is not allowed/.test(m))).toEqual([]);
});
