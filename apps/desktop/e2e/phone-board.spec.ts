import { rm } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { BoardOp, KanbanBoard } from '@oide/protocol';
import { invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, middleOf, phoneShot, touch } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * A kanban board on a phone (wiki kanban-boards.md › On a phone), by finger only on the built web server: the columns one
 * at a time, a card in a sheet, moved, approved, edited and commented. The last test looks at it with a mouse.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
/** With the on-screen keyboard open. */
const KEYBOARD = { width: 390, height: 420 };
const AREA = 'board';
const BOARD = 'Phone board';
const COLUMNS = ['Proposed', 'Approved', 'In progress', 'In review', 'Shipped', "Won't do"];
const CARD = 'Export the usage table';
const NEXT = 'Show the last sync time';
const BODY = `## Why

People copy the numbers by hand into a spreadsheet every Friday.

## What to build

${Array.from({ length: 12 }, (_, i) => `${i + 1}. A step of the work that takes a line or two on a narrow screen.`).join('\n')}

## Acceptance criteria

- [ ] The file opens in a spreadsheet.
- [ ] Every row of the table is in it.`;

let ctx: LaunchedWebApp;
let page: Page;
let repo: string;
let boardId: string;

test.describe.configure({ mode: 'serial', timeout: 60_000 });

const invoke = (command: string, input?: unknown) => invoker(page)(command, input);
const apply = (ops: BoardOp[]) => invoke('artifacts.boardApply', { id: boardId, ops });
const saved = async () => JSON.parse(((await invoke('artifacts.get', { id: boardId })) as { content: string }).content) as KanbanBoard;
const cardNow = async (title = CARD) => (await saved()).cards.find((c) => c.title === title)!;
const columnNow = async (title = CARD) => {
  const b = await saved();
  return b.columns.find((c) => c.id === b.cards.find((x) => x.title === title)!.column)!.name;
};
const titlesIn = async (column: string) => {
  const b = await saved();
  return b.cards.filter((c) => c.column === b.columns.find((x) => x.name === column)!.id).map((c) => c.title);
};
const approval = async (title = CARD) => ((await invoke('artifacts.boardApprovals', { id: boardId })) as { cards: Record<string, { state: string }> }).cards[(await cardNow(title)).id]?.state;

const view = () => page.getByRole('region', { name: `${BOARD} (open)` });
const names = () => page.getByRole('navigation', { name: 'Go to column' });
const nameOf = (column: string) => names().getByRole('button', { name: new RegExp(`^${column}`) });
const cards = (column: string) => page.getByRole('list', { name: `${column} cards`, exact: true });
const lane = (column: string) => cards(column).locator('xpath=ancestor::li[1]');
const card = (title: string) => page.getByRole('button', { name: title, exact: true });
const more = (title: string) => page.getByRole('button', { name: `Actions for ${title}` });
const menu = () => page.getByRole('menu');
const item = (name: string) => menu().getByRole('menuitem', { name, exact: true });
const sheet = () => page.getByRole('dialog', { name: 'Card' });
const closeSheet = () => sheet().getByRole('button', { name: 'Close', exact: true }).tap();
const description = () => sheet().getByRole('region', { name: 'Description' });
const comments = () => sheet().getByRole('region', { name: 'Comments' });

/** Where the board and a column are scrolled to. */
const place = (column: string) =>
  cards(column).evaluate((list) => {
    const box = list.closest('[aria-label="Columns"]')!.parentElement!;
    return { left: Math.round(box.scrollLeft), top: Math.round(list.scrollTop) };
  });

/** A tap on its name, then the column stands at the board's left edge. */
async function goTo(column: string): Promise<void> {
  await nameOf(column).tap();
  await expect(nameOf(column)).toHaveAttribute('aria-current', 'true');
  await expect.poll(() => lane(column).evaluate((el) => Math.round(el.getBoundingClientRect().left))).toBe(8);
}

/** A tap where nothing is: the empty end of the Autopilot line. */
const tapBeside = () => page.touchscreen.tap(370, 126);

/** Lies wholly in the window, and a finger on its middle hits it. */
async function expectTappable(control: Locator): Promise<void> {
  await expect(control).toBeInViewport({ ratio: 0.99 });
  await expect
    .poll(() =>
      control.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }),
    )
    .toBe(true);
}

async function clearToasts(): Promise<void> {
  await page.getByRole('button', { name: /^Dismiss: / }).evaluateAll((buttons) => buttons.forEach((b) => (b as HTMLElement).click()));
}

async function shots(name: string, check: () => Promise<void> = async () => undefined): Promise<void> {
  await clearToasts();
  for (const size of [SMALL_PHONE, PHONE]) {
    await page.setViewportSize(size);
    // What follows the window's size does so a moment later.
    await expect(check).toPass({ timeout: 10_000 });
    await phoneShot(page, AREA, name);
  }
}

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-phone-board-');
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo }, { phone: true });
  page = ctx.page;
  page.setDefaultTimeout(10_000);
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  const projectId = ((await opened) as { id: string }).id;
  boardId = ((await invoke('artifacts.create', { title: BOARD, kind: 'board', projectId, location: 'app-data' })) as { id: string }).id;
  await apply([
    ...Array.from({ length: 6 }, (_, i): BoardOp => ({ op: 'add_card', title: `Idea number ${i + 1} for the usage screen`, column: 'Proposed', props: { Priority: 'P2', Type: 'Improve' } })),
    { op: 'add_card', title: CARD, column: 'Proposed', props: { Priority: 'P1', Effort: 'M', Type: 'Build' }, body: BODY },
    { op: 'add_card', title: NEXT, column: 'Proposed', props: { Priority: 'P3' } },
    { op: 'add_card', title: 'Sort by column', column: 'Shipped' },
    { op: 'add_card', title: 'A desktop widget', column: "Won't do" },
  ]);
  await primaryNav(page).getByRole('button', { name: 'Artifacts' }).tap();
  await page.getByRole('tabpanel', { name: 'Artifacts' }).locator('button[aria-pressed]').filter({ hasText: BOARD }).tap();
  await expect(view()).toBeVisible();
});

test.afterAll(async () => {
  await ctx?.close();
  if (repo) await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

test.beforeEach(() => page.setViewportSize(PHONE));

test('a column nearly fills the screen, and every one is reached by its name or a swipe', async () => {
  await shots('board', async () => {
    const width = page.viewportSize()!.width;
    const [own, next] = [(await lane('Proposed').boundingBox())!, (await lane('Approved').boundingBox())!];
    expect(own.width).toBeGreaterThan(width * 0.8);
    expect(own.x + own.width).toBeLessThanOrEqual(width);
    // The next one peeks in.
    expect(next.x).toBeLessThan(width - 20);
    await expectInReach(view().getByRole('main'));
  });
  await expect(nameOf('Proposed')).toHaveText(/8/);
  for (const c of COLUMNS) await expectFingerSize(nameOf(c));
  for (const name of [`New card in Proposed`, 'Collapse Proposed', 'Column Proposed actions']) await expectFingerSize(lane('Proposed').getByRole('button', { name, exact: true }).first());
  await expectFingerSize(more(CARD));
  await expect(more(CARD).locator('xpath=ancestor::*[@data-card-menu]')).toHaveCSS('opacity', '1');

  for (const c of COLUMNS) await goTo(c);
  await shots('last-column', async () => {
    await goTo("Won't do");
    await expect(lane("Won't do")).toBeInViewport({ ratio: 0.99 });
  });
  // A collapsed column opens when its name is tapped.
  await lane("Won't do").getByRole('button', { name: "Collapse Won't do" }).tap();
  await goTo('Proposed');
  await goTo("Won't do");
  await expect(card('A desktop widget')).toBeVisible();

  await goTo('Proposed');
  const before = await saved();
  const y = 500;
  await touch(page, { x: 330, y }, { path: Array.from({ length: 12 }, (_, i) => ({ x: 330 - i * 20, y })), holdMs: 150 });
  await expect(nameOf('Approved')).toHaveAttribute('aria-current', 'true');
  await expect.poll(() => lane('Approved').evaluate((el) => Math.round(el.getBoundingClientRect().left))).toBe(8);
  await goTo('Proposed');
  const at = await middleOf(card('Idea number 3 for the usage screen'));
  await touch(page, at, { path: Array.from({ length: 12 }, (_, i) => ({ x: at.x, y: at.y - i * 15 })), holdMs: 150 });
  await expect.poll(async () => (await place('Proposed')).top).toBeGreaterThan(60);
  // Scrolling moved no card and opened none.
  expect(await saved()).toEqual(before);
  await expect(sheet()).toHaveCount(0);
});

test('a tap opens the whole card in a sheet; Close and Back return to the same place', async () => {
  await goTo('Proposed');
  await card(CARD).scrollIntoViewIfNeeded();
  const before = await place('Proposed');
  expect(before.top).toBeGreaterThan(0);

  await card(CARD).tap();
  await expect(sheet()).toBeVisible();
  await expect(sheet().getByRole('textbox', { name: 'Title' })).toHaveValue(CARD);
  await shots('card-top', async () => {
    expect((await sheet().getByRole('textbox', { name: 'Title' }).boundingBox())!.height).toBeGreaterThan(20);
    const area = (await page.locator('[data-screen="artifacts"]').boundingBox())!;
    expect(await sheet().boundingBox()).toEqual(area);
    await expectTappable(sheet().getByRole('button', { name: 'Close', exact: true }));
    await expectInReach(sheet());
    await expectFieldText(sheet());
    // The start of the description is there before anything is scrolled, and what approves the card comes after it.
    await expect(description().getByText('People copy the numbers by hand')).toBeInViewport({ ratio: 0.99 });
  });
  const tops = await Promise.all(
    [sheet().getByRole('combobox', { name: 'Type' }), description(), sheet().getByRole('button', { name: 'Move to Approved' }), sheet().getByRole('region', { name: 'Agents' }), comments()].map(async (l) => (await l.boundingBox())!.y),
  );
  expect(tops).toEqual([...tops].sort((a, b) => a - b));
  for (const c of await sheet().locator('button:visible, input:visible, select:visible').all()) await expectFingerSize(c);
  await expect(sheet().getByText('Moving it there approves it for an agent.')).toBeVisible();
  await shots('card-end', async () => {
    await comments().getByRole('button', { name: 'Comment', exact: true }).scrollIntoViewIfNeeded();
    await expectTappable(comments().getByRole('button', { name: 'Comment', exact: true }));
  });
  await closeSheet();
  await expect(sheet()).toHaveCount(0);
  expect(await place('Proposed')).toEqual(before);

  await card(CARD).tap();
  await expect(sheet()).toBeVisible();
  await page.goBack();
  await expect(sheet()).toHaveCount(0);
  await expect(view()).toBeVisible();
  expect(await place('Proposed')).toEqual(before);
});

test('the menu moves a card up, down and to every column, and the board stays where it is', async () => {
  await goTo('Proposed');
  await more(CARD).tap();
  for (const c of COLUMNS.slice(1)) await expect(item(`Move to ${c}`)).toBeAttached();
  await expect(menu()).not.toContainText('Alt+');
  await shots('card-menu', () => expectInReach(menu()));
  for (const i of await menu().getByRole('menuitem').all()) await expectFingerSize(i);
  await item('Move up').tap();
  await expect.poll(async () => (await titlesIn('Proposed')).indexOf(CARD)).toBe(5);
  await more(CARD).tap();
  await item('Move down').tap();
  await expect.poll(async () => (await titlesIn('Proposed')).indexOf(CARD)).toBe(6);

  // A pick in the menu is no tap on the card under it.
  await expect(sheet()).toHaveCount(0);

  let from = 'Proposed';
  for (const to of [...COLUMNS.slice(1), 'Proposed']) {
    await goTo(from);
    const { left } = await place(from);
    await more(CARD).tap();
    await item(`Move to ${to}`).tap();
    await expect.poll(() => columnNow()).toBe(to);
    await expect(nameOf(from)).toHaveAttribute('aria-current', 'true');
    expect((await place(from)).left).toBe(left);
    from = to;
  }
});

test('a long press opens the same menu and drags nothing', async () => {
  await goTo('Proposed');
  const before = await saved();
  await card(CARD).scrollIntoViewIfNeeded();
  const at = await middleOf(card(CARD));
  await touch(page, at, { holdMs: 700 });
  await expect(menu()).toHaveAccessibleName(`Actions for ${CARD}`);
  await expect(item('Move to Approved')).toBeVisible();
  await expect(sheet()).toHaveCount(0);
  await tapBeside();
  await expect(menu()).toHaveCount(0);
  expect(await page.locator('[draggable="true"]').count()).toBe(0);
  expect(await saved()).toEqual(before);
});

test('a pick in the long-press menu keeps the place, wherever the focus was', async () => {
  // The focus goes to the next card in Proposed, and a swipe or a long press does not take it along.
  const other = 'Idea number 2 for the usage screen';
  await goTo('Proposed');
  await more(other).tap();
  await item('Move to Shipped').tap();
  await expect.poll(() => columnNow(other)).toBe('Shipped');
  const focused = () => page.evaluate(() => document.activeElement?.closest('[data-column-id]')?.querySelector('h3')?.textContent);
  await expect.poll(focused).toMatch(/^Proposed/);
  const press = async (title: string) => {
    await touch(page, await middleOf(card(title)), { holdMs: 700 });
    await expect(menu()).toHaveAccessibleName(`Actions for ${title}`);
  };
  /** Swiped there, not by its name: a tap would take the focus. */
  const swipeTo = async (column: string) => {
    for (let i = 0; i < 6 && (await nameOf(column).getAttribute('aria-current')) !== 'true'; i++) {
      await touch(page, { x: 330, y: 640 }, { path: Array.from({ length: 12 }, (_, n) => ({ x: 330 - n * 20, y: 640 })), holdMs: 150 });
      await page.waitForTimeout(500);
    }
    await expect.poll(() => lane(column).evaluate((el) => Math.round(el.getBoundingClientRect().left))).toBe(8);
  };
  await swipeTo('Shipped');
  expect(await focused()).toMatch(/^Proposed/);
  const { left } = await place('Shipped');
  /** Smooth scrolling would take a moment to show. */
  const stayed = async () => {
    await page.waitForTimeout(600);
    expect((await place('Shipped')).left).toBe(left);
  };

  await press(other);
  await item('Delete card').tap();
  await page.getByRole('dialog', { name: `Delete ${other}?` }).getByRole('button', { name: 'Cancel' }).tap();
  await stayed();
  await press(other);
  await item('Open').tap();
  await closeSheet();
  await stayed();
  await press(other);
  await item('Move to In review').tap();
  await expect.poll(() => columnNow(other)).toBe('In review');
  await stayed();

  // The same inside one long column: the focus on its first card, a pick on its last.
  await goTo('Proposed');
  await cards('Proposed').evaluate((el) => (el.scrollTop = 0));
  const first = (await titlesIn('Proposed'))[0]!;
  await card(first).tap();
  await closeSheet();
  await cards('Proposed').evaluate((el) => (el.scrollTop = el.scrollHeight));
  const { top } = await place('Proposed');
  expect(top).toBeGreaterThan(100);
  await press(NEXT);
  await item('Open').tap();
  await closeSheet();
  await page.waitForTimeout(600);
  expect((await place('Proposed')).top).toBe(top);
});

test('Back saves a title still being typed', async () => {
  await goTo('Proposed');
  await card(NEXT).tap();
  const title = sheet().getByRole('textbox', { name: 'Title' });
  await title.tap();
  await title.fill(`${NEXT} again`);
  await expect(title).toBeFocused();
  await page.goBack();
  await expect(sheet()).toHaveCount(0);
  await expect.poll(async () => (await saved()).cards.some((c) => c.title === `${NEXT} again`)).toBe(true);
  await apply([{ op: 'update_card', cardId: (await cardNow(`${NEXT} again`)).id, title: NEXT }]);
  await expect(card(NEXT)).toBeVisible();
});

test('moving a card to the queue approves it; one that changed or came another way waits for a tap on Approve', async () => {
  await goTo('Proposed');
  await card(CARD).tap();
  await sheet().getByRole('button', { name: 'Move to Approved' }).tap();
  await expect(sheet().getByRole('region', { name: 'Approval' })).toContainText('Approved');
  // The sheet stays where the button was, under the description.
  await expect(sheet().getByRole('region', { name: 'Approval' })).toBeInViewport({ ratio: 0.99 });
  await expect.poll(() => approval()).toBe('approved');
  await phoneShot(page, AREA, 'card-approved');
  await closeSheet();
  await expect(nameOf('Proposed')).toHaveAttribute('aria-current', 'true');

  // From the menu too.
  await more(NEXT).tap();
  await item('Move to Approved').tap();
  await expect.poll(() => approval(NEXT)).toBe('approved');

  // Moved without a person who saw it: not approved, until they say so.
  const idea = 'Idea number 1 for the usage screen';
  await apply([{ op: 'move_card', cardId: (await cardNow(idea)).id, column: 'Approved' }]);
  expect(await approval(idea)).not.toBe('approved');
  await goTo('Approved');
  const chip = cards('Approved').getByRole('listitem').filter({ hasText: idea }).getByText('Not approved', { exact: true });
  // A tap on the chip explains it and does not open the card.
  await chip.tap();
  await expect(page.locator('[role="tooltip"][data-open]')).toContainText(/approve/i);
  await phoneShot(page, AREA, 'chip-explained');
  await expect(sheet()).toHaveCount(0);
  await tapBeside();
  await expect(page.locator('[role="tooltip"][data-open]')).toHaveCount(0);
  await cards('Approved').getByText('Priority: P1', { exact: true }).tap();
  await expect(page.locator('[role="tooltip"][data-open]')).toHaveText('Priority: P1');
  await tapBeside();

  await card(idea).tap();
  await sheet().getByRole('button', { name: 'Approve', exact: true }).tap();
  await expect.poll(() => approval(idea)).toBe('approved');
  await closeSheet();
});

test('a card is edited with the keyboard open, gets a photo, and a comment that is deleted again', async () => {
  await goTo('Approved');
  await card(CARD).tap();
  await sheet().getByRole('combobox', { name: 'Effort' }).selectOption({ label: 'L' });
  await expect.poll(async () => { const b = await saved(); const p = b.properties.find((x) => x.name === 'Effort')!; return p.options!.find((o) => o.id === b.cards.find((c) => c.title === CARD)!.props[p.id])!.name; }).toBe('L');

  await sheet().getByRole('button', { name: 'Edit', exact: true }).tap();
  const text = sheet().getByRole('textbox', { name: 'Description (Markdown)' });
  await expect(text).toBeFocused();
  await page.setViewportSize(KEYBOARD);
  await expect(text).toBeInViewport({ ratio: 0.99 });
  await expectTappable(sheet().getByRole('button', { name: 'Save', exact: true }));
  await phoneShot(page, AREA, 'description-keyboard');
  // Back asks before it drops what was typed.
  await text.press('Control+End');
  await text.pressSequentially('\n\nOne more line.');
  await page.goBack();
  await page.getByRole('dialog', { name: 'Discard what you typed?' }).getByRole('button', { name: 'Keep editing' }).tap();
  await expect(text).toHaveValue(/One more line\.$/);
  // In a window made wide (a tablet's split view) the card is a panel beside the board with the description further down: the text and its focus go along.
  await page.setViewportSize({ width: 844, height: 900 });
  await expect(page.getByRole('complementary', { name: 'Card' })).toBeVisible();
  await expect(text).toHaveCount(0);
  const turned = page.getByRole('textbox', { name: 'Description (Markdown)' });
  await expect(turned).toHaveValue(/One more line\.$/);
  await expect(turned).toBeFocused();
  await page.setViewportSize(KEYBOARD);
  await expect(text).toHaveValue(/One more line\.$/);
  await expect(text).toBeFocused();

  // A photo as a phone takes it: over the limit for one image, so it is made smaller.
  const photo = Buffer.from(
    await page.evaluate(() => {
      const c = document.createElement('canvas');
      [c.width, c.height] = [2600, 1950];
      const g = c.getContext('2d')!;
      const d = g.createImageData(c.width, c.height);
      const words = new Uint32Array(d.data.buffer);
      for (let i = 0; i < words.length; i++) words[i] = (Math.random() * 0xffffff) | 0xff000000;
      g.putImageData(d, 0, 0);
      return c.toDataURL('image/jpeg', 0.95).split(',')[1]!;
    }),
    'base64',
  );
  expect(photo.length).toBeGreaterThan(3_932_160);
  const chooser = page.waitForEvent('filechooser');
  await sheet().getByRole('button', { name: 'Add image' }).tap();
  await (await chooser).setFiles({ name: 'IMG_0042.jpg', mimeType: 'image/jpeg', buffer: photo });
  await expect(sheet().getByRole('list', { name: 'Images in the description' }).getByRole('img')).toBeVisible();
  await sheet().getByRole('button', { name: 'Save', exact: true }).tap();
  await expect(text).toHaveCount(0);
  await expect.poll(async () => (await cardNow()).body).toMatch(/One more line\.[\s\S]*!\[Screenshot\]\(images\/[0-9a-f]{64}\.(webp|jpg)\)/);
  await page.setViewportSize(PHONE);

  const box = comments().getByRole('textbox', { name: 'Add a comment' });
  await box.tap();
  await page.setViewportSize(KEYBOARD);
  await box.fill('Please add a header row.');
  await expect(box).toBeInViewport({ ratio: 0.99 });
  await expectTappable(comments().getByRole('button', { name: 'Comment', exact: true }));
  await phoneShot(page, AREA, 'comment-keyboard');
  await comments().getByRole('button', { name: 'Comment', exact: true }).tap();
  await expect.poll(async () => (await cardNow()).comments.map((c) => c.text)).toEqual(['Please add a header row.']);
  await page.setViewportSize(PHONE);
  const remove = comments().getByRole('button', { name: /^Delete comment by/ });
  await expectFingerSize(remove);
  await phoneShot(page, AREA, 'comment');
  await remove.tap();
  await expect.poll(async () => (await cardNow()).comments.length).toBe(0);
  await closeSheet();
});

test('readiness is a sheet too, and a card opened over it closes back to it', async () => {
  await view().getByRole('button', { name: /^Ready: / }).tap();
  const readiness = page.getByRole('dialog', { name: 'Autopilot readiness' });
  await expect(readiness).toBeVisible();
  await shots('readiness', async () => {
    expect(await readiness.boundingBox()).toEqual(await page.locator('[data-screen="artifacts"]').boundingBox());
    expect((await readiness.boundingBox())!.x).toBe(0);
    await expectInReach(readiness);
  });
  for (const b of await readiness.getByRole('button').all()) await expectFingerSize(b);
  await readiness.getByRole('button', { name: 'Open the first one' }).tap();
  await expectTappable(sheet().getByRole('button', { name: 'Close', exact: true }));
  await page.goBack();
  await expect(sheet()).toHaveCount(0);
  await expectTappable(readiness.getByRole('button', { name: 'Close', exact: true }));
  await page.goBack();
  await expect(readiness).toHaveCount(0);
  await expect(view()).toBeVisible();
});

test('with a mouse, cards drag, and the card and readiness are panels beside the board', async () => {
  const context = await page.context().browser()!.newContext({ viewport: { width: 1600, height: 900 } });
  try {
    const wide = await context.newPage();
    wide.setDefaultTimeout(10_000);
    await wide.goto(ctx.url);
    await wide.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Artifacts' }).or(wide.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Artifacts' })).first().click();
    await wide.getByRole('tabpanel', { name: 'Artifacts' }).getByRole('button', { name: new RegExp(BOARD) }).click();
    await wide.getByRole('button', { name: 'Open', exact: true }).click();
    const tile = wide.locator('li[data-card-id]').filter({ has: wide.getByRole('button', { name: CARD, exact: true }) });
    const inProgress = wide.getByRole('list', { name: 'In progress cards', exact: true });
    await expect(wide.getByRole('navigation', { name: 'Go to column' })).toHaveCount(0);
    expect((await inProgress.locator('xpath=ancestor::li[1]').boundingBox())!.width).toBe(280);
    await tile.locator('[draggable="true"]').dragTo(inProgress);
    await expect.poll(() => columnNow()).toBe('In progress');
    await inProgress.getByRole('button', { name: CARD, exact: true }).click();
    const panel = wide.getByRole('complementary', { name: 'Card' });
    const [p, main] = [(await panel.boundingBox())!, (await wide.getByRole('main', { name: `${BOARD} board` }).boundingBox())!];
    expect(p.width).toBe(420);
    const y = async (name: string) => (await panel.getByRole('region', { name }).boundingBox())!.y;
    expect(await y('Agents')).toBeLessThan(await y('Description'));
    expect(p.x).toBeGreaterThanOrEqual(main.x + main.width - 1);
    await expect(wide.getByRole('separator', { name: 'Resize the card details' })).toBeAttached();
    await panel.getByRole('button', { name: 'Close the card' }).click();
    await expect(panel).toHaveCount(0);
    await wide.getByRole('button', { name: /^Ready: / }).click();
    await expect.poll(async () => (await wide.getByRole('complementary', { name: 'Autopilot readiness' }).boundingBox())?.width).toBe(340);
  } finally {
    await context.close();
  }
});
