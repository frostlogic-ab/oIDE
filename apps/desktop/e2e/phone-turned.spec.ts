import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectInReach, goToScreen, phoneShot } from './phone';
import { AGENTS, BOARD, DESIGN, DOC, fillLibrary, launchWalk, openProject, READY_CARD, SHOP, WHITEBOARD, clearToasts, type Walk } from './walkthrough-data';

/**
 * A phone on its side (wiki phone.md › A turned phone), by touch on the built web server: it keeps the phone's layout, what is open
 * and typed stays when it turns, the fields and their buttons are in view with the keyboard open too, and a tablet, with its
 * keyboard open as well, keeps the wide layout. phone-walkthrough.spec.ts has the main screens at this size.
 */

const PHONE = { width: 390, height: 844 };
const TURNED = { width: 844, height: 390 };
/** What an iPhone's keyboard and address bar leave of it. */
const TURNED_KEYBOARD = { width: 844, height: 140 };
/** An iPhone SE on its side: narrower than 700px, and as low. */
const SMALL_TURNED = { width: 667, height: 331 };
const TABLET = { width: 1024, height: 768 };
const AREA = 'turned';

let walk: Walk;
let page: Page;

test.describe.configure({ timeout: 120_000 });

const button = (name: string | RegExp, root: Page | Locator = page) => root.getByRole('button', { name, exact: typeof name === 'string' });
const main = () => page.getByRole('main');
const nav = () => page.getByRole('navigation', { name: 'Primary' });
const box = async (l: Locator) => (await l.boundingBox())!;

/** Lies wholly inside the window with nothing over its middle. Polled: the page follows a new window size a moment later. */
async function expectTappable(control: Locator): Promise<void> {
  await expect(control).toBeInViewport({ ratio: 0.99 });
  await expect
    .poll(() => control.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), { message: `${control} is not covered` })
    .toBe(true);
}

async function openArtifact(title: string): Promise<void> {
  await goToScreen(page, 'Artifacts');
  await page.getByRole('tabpanel', { name: 'Artifacts' }).locator('button[aria-pressed]').filter({ hasText: title }).tap();
  await expect(page.getByRole('region', { name: `${title} (open)` })).toBeVisible();
}

test.beforeAll(async () => {
  walk = await launchWalk();
  page = walk.page;
  await openProject(walk, SHOP);
  await fillLibrary(walk);
  await walk.spawn(SHOP, AGENTS.wide, 'make it wide', 'turn-ended');
});
test.afterAll(() => walk?.close());

test.beforeEach(async () => {
  await page.setViewportSize(PHONE);
  await page.reload();
  await expect(button(/^Projects: /, main())).toBeVisible({ timeout: 20_000 });
  await clearToasts(page);
});

test('a turned phone has the bottom bar; a tablet, its keyboard open or not, has the rail', async () => {
  const more = nav().getByRole('button', { name: /^More/ });
  const status = page.locator('[data-testid="status-projects"]');
  for (const size of [PHONE, TURNED, SMALL_TURNED, TURNED_KEYBOARD]) {
    await page.setViewportSize(size);
    await expect(more).toBeVisible();
    await expect(status).toHaveCount(0);
  }
  await page.setViewportSize(TABLET);
  await expect(more).toHaveCount(0);
  await expect(status).toHaveCount(1);
  expect((await box(nav())).width).toBe(56);
  // Chrome makes the window lower for the keyboard, the screen stays what it is.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { ...TABLET, height: 400, screenWidth: TABLET.width, screenHeight: TABLET.height, deviceScaleFactor: 1, mobile: true });
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight, screen.height])).toEqual([1024, 400, 768]);
  await page.waitForTimeout(300);
  await expect(more).toHaveCount(0);
  expect((await box(nav())).width).toBe(56);
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await cdp.detach();
});

test('Settings stays on its list, an open section with its draft stays, and a sheet too', async () => {
  await goToScreen(page, 'Settings');
  const list = page.getByRole('navigation', { name: 'Settings' });
  await expect(list).toBeVisible();
  for (const size of [TURNED, PHONE]) {
    await page.setViewportSize(size);
    await page.waitForTimeout(200);
    await expect(list).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Extra CLI flags' })).toHaveCount(0);
  }
  await button('Agents', list).tap();
  const most = page.getByRole('spinbutton', { name: /Max/ }).first();
  await most.fill('7');
  for (const size of [TURNED, PHONE]) {
    await page.setViewportSize(size);
    await expect(most).toHaveValue('7');
    await expect(most).toBeFocused();
    await expect(list).toBeHidden();
  }
  await page.goBack();
  await nav().getByRole('button', { name: /^More/ }).tap();
  const more = page.getByRole('dialog', { name: 'More' });
  await page.setViewportSize(TURNED);
  await expect(more).toBeVisible();
  await expectInReach(more);
  await phoneShot(page, AREA, 'more');
});

test('Spawn and a menu keep what they hold, inside the window', async () => {
  await button(/^Spawn agent/, main()).first().tap();
  const spawn = page.getByRole('dialog', { name: 'Spawn an agent' });
  const goal = spawn.getByRole('textbox').first();
  await goal.fill('Add a page');
  for (const size of [TURNED, PHONE, TURNED]) {
    await page.setViewportSize(size);
    await expect(goal).toHaveValue('Add a page');
    await expectTappable(button(/^Spawn agent/, spawn));
  }
  await page.setViewportSize(PHONE);
  await button('Close', spawn).tap();
  await button(/^Discard/).last().tap();

  await main().getByRole('button', { name: new RegExp(`^${AGENTS.wide}`) }).last().tap();
  await button('Actions for this message', main()).last().tap();
  await page.setViewportSize(TURNED);
  await expectInReach(page.getByRole('menu').last());
});

test('Focus: the header is one row, some of the transcript shows, and Send stays in view with the keyboard open', async () => {
  await main().getByRole('button', { name: new RegExp(`^${AGENTS.wide}`) }).last().tap();
  const field = main().getByRole('combobox', { name: 'Message this agent' });
  await field.fill('half a thought');
  await page.setViewportSize(TURNED);
  await expect(field).toHaveValue('half a thought');
  const [a, b] = [await box(button('Agents', main())), await box(main().getByRole('heading', { level: 1 }))];
  expect(Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThan(6);
  await field.tap();
  await page.setViewportSize(TURNED_KEYBOARD);
  await expectTappable(field);
  await expectTappable(button('Send', main()));
  await phoneShot(page, AREA, 'focus-keyboard');
});

test('an open artifact: its switches are in its header, and its agent can be written to with the keyboard open', async () => {
  for (const title of [DOC, DESIGN, WHITEBOARD, BOARD]) {
    await page.setViewportSize(TURNED);
    await openArtifact(title);
    const header = await box(page.getByTestId('artifact-header-row'));
    const switches = await box(page.getByTestId('artifact-switches'));
    expect(switches.y).toBeGreaterThanOrEqual(header.y);
    expect(switches.y + switches.height).toBeLessThanOrEqual(header.y + header.height);
    // The artifact itself has more than a third of the window.
    const room = await box(title === DESIGN ? page.locator('iframe').first() : main());
    expect(Math.min(TURNED.height, room.y + room.height) - room.y, title).toBeGreaterThan(TURNED.height / 3);
    await page.getByRole('radio', { name: /^Agent/ }).tap();
    const field = page.getByRole('textbox', { name: 'Message a new agent for this artifact' });
    await field.fill('Shorter');
    await expectTappable(button('Start the agent'));
    await page.setViewportSize(TURNED_KEYBOARD);
    await expectTappable(field);
    await expectTappable(button('Start the agent'));
    if (title === DOC) await phoneShot(page, AREA, 'doc-agent-keyboard');
    // Upright and back: the message is still there.
    for (const size of [PHONE, TURNED]) {
      await page.setViewportSize(size);
      await expect(field).toHaveValue('Shorter');
    }
    await page.reload();
  }
});

test('the orchestrator: its field and Send are in view, with the keyboard open too', async () => {
  await page.setViewportSize(TURNED);
  await button(/^Orchestrator, /).tap();
  const panel = page.getByRole('dialog', { name: 'Orchestrator' });
  const field = panel.getByRole('textbox', { name: 'Message the orchestrator' });
  await field.fill('What waits for me?');
  for (const size of [TURNED, TURNED_KEYBOARD, PHONE, TURNED]) {
    await page.setViewportSize(size);
    await expect(field).toHaveValue('What waits for me?');
    await expectTappable(field);
    await expectTappable(button('Send', panel));
  }
  await field.fill('');
});

test('a design: its canvas has one row of tools, and Design stands beside the page', async () => {
  await page.setViewportSize(TURNED);
  await openArtifact(DESIGN);
  await button('Select').tap();
  await page.frameLocator('iframe').first().getByRole('heading').first().tap();
  const design = page.getByRole('complementary', { name: 'Design' });
  if (!(await design.isVisible())) await button('Design', main()).tap();
  await expect(design).toBeVisible();
  const [d, f] = [await box(design), await box(page.locator('iframe').first())];
  expect(d.x).toBeGreaterThanOrEqual(f.x + f.width - 1);
  expect(d.height).toBeGreaterThan(TURNED.height / 3);
  await phoneShot(page, AREA, 'design-panel');
  await page.setViewportSize(PHONE);
  await expect.poll(async () => { const [p, i] = [await box(design), await box(page.locator('iframe').first())]; return p.y >= i.y + i.height - 1; }).toBe(true);

  await page.reload();
  await page.setViewportSize(TURNED);
  await openArtifact(DESIGN);
  await page.getByRole('radio', { name: 'Canvas' }).tap();
  const add = button('Add frame').first();
  await expectTappable(add);
  await expectTappable(button('Comment'));
  expect(Math.abs((await box(add)).y - (await box(button('Comment'))).y)).toBeLessThan(6);
  expect((await box(page.getByTestId('design-canvas'))).height).toBeGreaterThan(TURNED.height / 3);
  await phoneShot(page, AREA, 'design-canvas');
});

test('a board: whole columns beside each other, and an open card with what is typed in it stays', async () => {
  await openArtifact(BOARD);
  await page.setViewportSize(TURNED);
  await expect(page.getByRole('navigation', { name: 'Go to column' })).toBeHidden();
  const columns = page.getByRole('list', { name: 'Columns' }).locator('> li');
  await expect(columns.nth(1)).toBeInViewport({ ratio: 0.99 });
  await page.setViewportSize(PHONE);
  await button(READY_CARD).first().tap();
  const card = page.getByRole('dialog').last();
  await button('Edit', card).tap();
  const text = card.getByRole('textbox', { name: 'Description (Markdown)' });
  await text.fill('One more line.');
  for (const size of [TURNED, PHONE, TURNED]) {
    await page.setViewportSize(size);
    await expect(text).toHaveValue('One more line.');
    await expect(text).toBeFocused();
  }
  await expectInReach(card);
  await phoneShot(page, AREA, 'board-card');
});
