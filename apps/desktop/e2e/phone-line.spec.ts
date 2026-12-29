import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { expectFingerSize, expectInReach, middleOf, phoneShot, touch } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The Line on a phone (wiki screen-wall.md › The Line on a phone), by tapping only: what a row says, its menu by "…" and
 * by a long press, the river's chips, three answers, and the same rows in Focus's list. The built web server in a real
 * browser with touch.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
const SIZES = [SMALL_PHONE, PHONE];
const AREA = 'line';

const LONG = 'Move the checkout to the new payment service and keep the old one for a while';
const SEARCH = 'Rebuild the search index every night';
const DRAFTS = 'Clean up the drafts nobody has opened';
const QUESTION = 'Fix the broken links in the handbook';
const DONE = 'Show the delivery date on the order page';
const QUEUED = 'Proofread every page of the docs site';
const ASKS = [
  { title: LONG, has: 'install it', command: 'pnpm install --frozen-lockfile' },
  { title: SEARCH, has: 'build it', command: 'pnpm build:index' },
  { title: DRAFTS, has: 'delete them', command: 'rm -rf drafts' },
];

type Agent = { id: string; title: string; status: string };

let ctx: LaunchedWebApp;
let page: Page;
let repo: string;
let files: string;

test.describe.configure({ mode: 'serial', timeout: 90_000 });

const invoke = (command: string, input?: unknown) => invoker(page)(command, input);
const main = () => page.getByRole('main', { name: 'Agents' });
const column = (name: string) => main().getByRole('region', { name, exact: true });
const row = (title: string) => main().getByRole('button', { name: new RegExp(`^${title}: `) });
const more = (title: string) => main().getByRole('button', { name: `Actions for ${title}` });
const menu = (title: string) => page.getByRole('menu', { name: `Actions for ${title}` });
const cards = () => page.getByRole('region', { name: 'What clears the most' }).getByRole('listitem');
const statusOf = async (title: string) => ((await invoke('agents.list')) as Agent[]).find((a) => a.title === title)?.status;
/** Toasts lie over the page for a few seconds. */
const toastsGone = () => expect(page.getByRole('button', { name: /^Dismiss/ })).toHaveCount(0, { timeout: 20_000 });

async function resize(size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await expect.poll(() => page.locator('#root').evaluate((el) => el.getBoundingClientRect().height)).toBe(size.height);
}

/** How many characters of the title in the row can be seen. */
const visibleTitle = (at: Locator, title: string) =>
  at.evaluate((el, title) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let text = walker.nextNode();
    while (text && text.textContent !== title) text = walker.nextNode();
    const box = text!.parentElement!.getBoundingClientRect();
    const range = document.createRange();
    return [...title].filter((_, i) => {
      range.setStart(text!, i);
      range.setEnd(text!, i + 1);
      const r = range.getBoundingClientRect();
      return r.bottom <= box.bottom + 1 && r.right <= box.right + 1;
    }).length;
  }, title);

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-phone-line-');
  files = mkdtempSync(join(tmpdir(), 'oide-e2e-phone-line-files-'));
  const script = join(files, 'script.json');
  writeFileSync(
    script,
    JSON.stringify({ turns: ASKS.map(({ has, command }) => ({ has, calls: [{ tool: 'Bash', input: { command, description: 'One step' } }], say: 'It is done.' })), otherwise: 'Shall I look at the pages in the archive too?' }),
  );
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo }, { phone: true });
  page = ctx.page;
  page.setDefaultTimeout(10_000);
  // The cards come in at this size.
  await resize(SMALL_PHONE);
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  const { id: projectId } = (await opened) as { id: string };
  // Extra CLI flags ask the person first (SEC-07).
  const saved = invoke('settings.update', { patch: { claude: { extraFlags: `--fake-scenario script --fake-script ${script}`.split('\\').join('/') } } });
  await page.getByRole('dialog').getByRole('button').last().tap();
  await saved;
  const spawn = async (title: string, goal: string, status: string, mode = 'default') => {
    await invoke('agents.spawn', { projectId, title, goal, mode, strategy: { kind: 'single', lead: { model: 'sonnet' } } });
    await expect.poll(() => statusOf(title), { timeout: 20_000 }).toBe(status);
  };
  await spawn(DONE, 'Add feature.txt [fake-scenario:review]', 'ready-for-review', 'acceptEdits');
  await spawn(QUESTION, 'Say hello', 'has-question');
  // Three that ask take the three slots, so the next one waits.
  for (const { title, has } of ASKS) await spawn(title, has, 'needs-permission');
  await spawn(QUEUED, 'Say hello', 'queued');
  await toastsGone();
});

test.afterAll(async () => {
  await ctx?.close();
  for (const dir of [repo, files]) if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const held = () => main().getByTestId('checks-list-held');
const question = () => page.getByRole('dialog', { name: /Run these checks/ });

test('with checks nobody accepted, the river and the first answer card are in the first screen', async () => {
  for (const size of SIZES) {
    await resize(size);
    await expect(held()).toContainText('1 agent held: accept checks');
    const accept = held().getByRole('button', { name: 'Accept', exact: true });
    await expectFingerSize(accept);
    expect((await held().boundingBox())!.height, 'two lines').toBeLessThan(64);
    expect(await held().evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expect(held()).toBeInViewport({ ratio: 1 });
    await expect(main().getByTestId('river')).toBeInViewport({ ratio: 1 });
    // The question came first, the three requests before it: nobody swiped, so the row is still at its start.
    await expect(cards()).toHaveCount(4);
    await expect(cards().last()).toContainText('1 has a question');
    await expect(cards().first()).toBeInViewport({ ratio: 1 });
    await phoneShot(page, AREA, 'checks-held');

    // The question shows the command; a no accepts nothing.
    await accept.tap();
    await expect(question()).toContainText("fs.existsSync('fixed.txt')");
    await phoneShot(page, AREA, 'checks-question');
    await question().getByRole('button', { name: 'Cancel' }).tap();
    await expect(question()).toHaveCount(0);
    await expect(accept).toBeEnabled();
    // Cancel is the person's own choice: no error says so. The answer is in, as Accept is enabled again.
    await expect(page.getByRole('button', { name: /^Dismiss/ })).toHaveCount(0);
  }
});

test('a row has the whole width, 30 characters of its title and what it waits for', async () => {
  for (const size of SIZES) {
    await resize(size);
    for (const title of [...ASKS.map((a) => a.title), QUESTION, QUEUED, DONE]) {
      await expectFingerSize(row(title));
      await expectFingerSize(more(title));
      expect(await visibleTitle(row(title), title), title).toBeGreaterThanOrEqual(30);
      const [r, m] = [(await row(title).boundingBox())!, (await more(title).boundingBox())!];
      expect(r.width + m.width, 'one agent beside no other').toBeGreaterThan(size.width - 30);
    }
    for (const { title, command } of ASKS) {
      await expect(row(title).getByText('Needs permission', { exact: false })).toBeVisible();
      await expect(row(title).getByText(command)).toBeVisible();
    }
    await expect(row(QUESTION).getByText('Shall I look at the pages in the archive too?')).toBeVisible();
    expect(await main().evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expectInReach(main());
    await column('Working').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await phoneShot(page, AREA, 'rows');
  }
});

test('every entry of a row’s menu can be tapped, from "…" and by a long press', async () => {
  for (const size of SIZES) {
    await resize(size);
    await more(LONG).scrollIntoViewIfNeeded();
    await more(LONG).tap();
    const entries = menu(LONG).getByRole('menuitem');
    const names = await entries.allTextContents();
    expect(names).toEqual(expect.arrayContaining(['Open in Focus', 'Pause', 'Stop', 'Copy branch name']));
    for (const entry of await entries.all()) {
      await entry.scrollIntoViewIfNeeded();
      await expect(entry).toBeInViewport({ ratio: 1 });
      await expectFingerSize(entry);
    }
    await phoneShot(page, AREA, 'row-menu');
    await page.touchscreen.tap(120, 22);
    await expect(menu(LONG)).toHaveCount(0);

    await touch(page, await middleOf(row(LONG)), { holdMs: 700 });
    await expect(entries).toHaveText(names);
    await page.touchscreen.tap(120, 22);
    await expect(menu(LONG)).toHaveCount(0);
    await expect(main()).toBeVisible();
  }
  await more(QUESTION).tap();
  await menu(QUESTION).getByRole('menuitem', { name: 'Rename…' }).tap();
  await expect(page.locator('[data-screen="focus"]')).toBeVisible();
});

test('Focus’s list has the same rows: their status in words and a "…"', async () => {
  const list = page.getByRole('complementary', { name: 'Other agents' });
  await page.keyboard.press('Escape');
  await page.getByRole('main').getByRole('button', { name: 'Agents', exact: true }).tap();
  for (const size of SIZES) {
    await resize(size);
    const inList = list.getByRole('button', { name: new RegExp(`^${LONG}: `) });
    await expectFingerSize(inList);
    await expect(inList.getByText('pnpm install --frozen-lockfile')).toBeVisible();
    expect(await visibleTitle(inList, LONG)).toBeGreaterThanOrEqual(30);
    await expectFingerSize(list.getByRole('button', { name: `Actions for ${LONG}` }));
    await expectInReach(list);
    await phoneShot(page, AREA, 'focus-list');
  }
  await list.getByRole('button', { name: `Actions for ${LONG}` }).tap();
  await expect(menu(LONG)).toBeVisible();
  await page.touchscreen.tap(120, 22);
  await expect(menu(LONG)).toHaveCount(0);
  await list.getByRole('button', { name: 'Close the agent list' }).tap();
  await primaryNav(page).getByRole('button', { name: 'Agents', exact: true }).tap();
});

test('the river’s chips can be scrolled to, and one lights up its agents', async () => {
  const chips = page.getByTestId('river-chips');
  for (const size of SIZES) {
    await resize(size);
    await chips.evaluate((el) => (el.scrollLeft = 0));
    const all = await chips.getByRole('button').all();
    expect(all.length).toBeGreaterThanOrEqual(3);
    for (const chip of all) {
      await expectFingerSize(chip);
      await expect(chip).toBeInViewport({ ratio: 1 });
    }
  }
  const asking = chips.getByRole('button', { name: '3 need permission' });
  await asking.tap();
  await expect(asking).toHaveAttribute('aria-pressed', 'true');
  await expect(row(LONG)).toHaveAttribute('data-light', 'lit');
  await expect(row(QUEUED)).toHaveAttribute('data-light', 'dimmed');
  await asking.tap();
  await expect(asking).toHaveAttribute('aria-pressed', 'false');
});

test('of the answer cards the next one shows at the right, and three are answered by tapping', async () => {
  const card = (command: string) => cards().filter({ hasText: command });
  for (const size of SIZES) {
    await resize(size);
    await cards().first().scrollIntoViewIfNeeded();
    const [first, second] = [(await cards().nth(0).boundingBox())!, (await cards().nth(1).boundingBox())!];
    expect(first.x + first.width).toBeLessThan(size.width);
    expect(size.width - second.x, 'of the next card').toBeGreaterThanOrEqual(30);
    expect(second.x + second.width).toBeGreaterThan(size.width);
    await phoneShot(page, AREA, 'answers');
  }
  for (const [i, { title, command }] of ASKS.entries()) {
    // A tap within half a second after the cards moved is taken for a double tap (SETTLE_MS).
    await page.waitForTimeout(600);
    const answer = card(command).getByRole('button', { name: i === 2 ? /^Deny/ : /^Allow/ });
    await card(command).evaluate((el) => el.scrollIntoView({ block: 'nearest', inline: 'start' }));
    await expect(answer).toBeInViewport({ ratio: 1 });
    await expectFingerSize(answer);
    await answer.tap();
    await expect(card(command)).toHaveCount(0);
    await expect.poll(() => statusOf(title), { timeout: 20_000 }).not.toBe('needs-permission');
    // The agent that waited for a slot starts and asks too: that card clears two now, so it comes in as the first.
    if (i === 0) await expect(cards().first()).toContainText('2 have a question', { timeout: 20_000 });
  }
  expect(ctx.consoleErrors).toEqual([]);
});

test('the row stays on the card the person swiped to, and the next one snaps into its place', async () => {
  await resize(SMALL_PHONE);
  const [oldest, middle, newest] = ASKS as [(typeof ASKS)[number], (typeof ASKS)[number], (typeof ASKS)[number]];
  const card = ({ command }: (typeof ASKS)[number]) => cards().filter({ hasText: command });
  const ask = async (a: (typeof ASKS)[number]) => {
    const { id } = ((await invoke('agents.list')) as Agent[]).find((x) => x.title === a.title)!;
    await invoke('agents.send', { agentId: id, message: { kind: 'text', text: `Now ${a.has}` } });
    await expect(card(a)).toHaveCount(1, { timeout: 20_000 });
  };
  /** Where a card stands in the window, across. */
  const left = async (at: Locator) => Math.round((await at.boundingBox())!.x);
  const expectSnapped = async (at: Locator) => {
    await expect.poll(() => left(at)).toBe(16);
    await expect(at).toBeInViewport({ ratio: 1 });
  };
  /** Moves the row by about one card: -1 to the next, 1 to the one before. */
  const swipe = async (to: -1 | 1) => {
    await toastsGone();
    const { y } = await middleOf(cards().first());
    const from = 180 - to * 130;
    await touch(page, { x: from, y }, { path: Array.from({ length: 13 }, (_, i) => ({ x: from + to * (i + 1) * 20, y })), holdMs: 100 });
  };

  // The question of two agents is the first card; the requests stand by the age of their agents.
  await expect(cards()).toHaveCount(1);
  await expect(cards()).toContainText('2 have a question');
  await ask(middle);
  await ask(newest);
  await cards().first().scrollIntoViewIfNeeded();
  await expectSnapped(cards().first());
  await swipe(-1);
  await expectSnapped(card(middle));

  await ask(oldest);
  await expect(cards().nth(1)).toContainText(oldest.command);
  await expectSnapped(card(middle));
  await phoneShot(page, AREA, 'answers-swiped');

  // Answered in the middle of the row: the next one takes its place, and the one after it shows at the right.
  await swipe(1);
  await expectSnapped(card(oldest));
  // As above: not within SETTLE_MS of the cards moving.
  await page.waitForTimeout(600);
  await card(oldest).getByRole('button', { name: /^Allow/ }).tap();
  await expect(card(oldest)).toHaveCount(0);
  await expectSnapped(card(middle));
  const next = (await card(newest).boundingBox())!;
  expect(SMALL_PHONE.width - next.x, 'of the next card').toBeGreaterThanOrEqual(30);
  expect(next.x + next.width).toBeGreaterThan(SMALL_PHONE.width);
  await phoneShot(page, AREA, 'answers-next');
  expect(ctx.consoleErrors).toEqual([]);
});

test('the checks are accepted from the banner once their commands were read, and it goes away', async () => {
  await held().getByRole('button', { name: 'Accept', exact: true }).tap();
  const yes = question().getByRole('button', { name: 'Accept checks' });
  await expect(question()).toContainText("fs.existsSync('fixed.txt')");
  // Disabled until the question is read to its end; this one fits the screen.
  await yes.tap();
  await expect(question()).toHaveCount(0);
  await expect(held()).toHaveCount(0, { timeout: 20_000 });
});
