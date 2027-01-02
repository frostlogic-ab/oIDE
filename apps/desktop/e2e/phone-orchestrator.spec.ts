import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, goToScreen, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The orchestrator on a phone (wiki orchestrator.md › On a phone), on the built web server in a real browser with touch: its
 * panel as a sheet, also as low as with the keyboard, a request, its question and permission prompt, a countdown cancelled
 * with the panel open and closed, one for a long command, a drive stopped, and a drive, a countdown and a voice line at once. The microphone is
 * Chromium's fake one (as in web-voice.spec.ts). The last test looks at the panel at 1280px with a mouse's layout.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
/** With the on-screen keyboard open. */
const KEYBOARD = { width: 390, height: 420 };
const SMALL_KEYBOARD = { width: 360, height: 420 };
const AREA = 'orchestrator';
const WAV = resolve(import.meta.dirname, '../src/main/voice/fixtures/create-a-design.wav');
const SAYS = 'Which projects are open?';
/** The longest title a card may have here: the countdown shows all of it. */
const LONG = 'Rewrite the sign-in page so that a person with two accounts can choose which of them to use';
const SHORT = 'Fix login';
const DRIVEN = ['First move', 'Second move', 'Third move', 'Fourth move', 'Last move'];

let ctx: LaunchedWebApp;
let page: Page;
let repo: string;
let boardId: string;
const cards: Record<string, string> = {};

test.describe.configure({ mode: 'serial', timeout: 120_000 });

const invoke = (command: string, input?: unknown) => invoker(page)(command, input);
const settings = (patch: Record<string, unknown>) => invoke('settings.update', { patch: { orchestrator: patch } });
const button = () => page.getByRole('button', { name: /^Orchestrator, / });
const panel = () => page.getByRole('dialog', { name: 'Orchestrator' });
const box = () => panel().getByRole('textbox', { name: 'Message the orchestrator' });
const lines = () => panel().getByRole('list', { name: 'Orchestrator transcript' });
const banner = () => page.getByTestId('drive-banner');
const pills = () => page.getByRole('group', { name: /^Confirm: / });
const voice = () => page.getByRole('status', { name: 'Voice', exact: true }).locator('..');
/** The two offers to download a voice: the panel's, for both models, and the one for a line that could not be spoken. */
const setUpVoice = () => panel().getByRole('group', { name: 'Set up voice' });
const voiceOffer = () => page.getByRole('dialog', { name: 'Download the voice model' });
const topBar = () => page.locator('header.h-header');
const rect = async (l: Locator) => (await l.boundingBox())!;

/** The app follows the visible window a moment after it changed (lib/viewport.ts). */
async function resize(size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await expect.poll(() => page.locator('#root').evaluate((el) => el.getBoundingClientRect().height)).toBe(size.height);
}

async function openPanel(): Promise<void> {
  if (!(await panel().isVisible())) await button().tap();
  await expect(panel()).toBeVisible();
}
async function closePanel(): Promise<void> {
  if (await panel().isVisible()) await panel().getByRole('button', { name: 'Close the orchestrator panel' }).tap();
  await expect(panel()).toBeHidden();
}

/** Every control of the panel in reach, the message row inside it (not over the bottom bar), and a part of the chat in view. */
async function expectPanelFits(): Promise<void> {
  await expectInReach(panel());
  const [sheet, row, chat] = [await rect(panel()), await rect(box()), await rect(lines())];
  expect(row.y + row.height).toBeLessThanOrEqual(sheet.y + sheet.height);
  expect(chat.height).toBeGreaterThan(20);
  expect(await panel().evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
}

/** Types a request and taps Send; the fake CLI makes the tool calls its lines name. */
async function ask(text: string, ...calls: string[]): Promise<void> {
  await openPanel();
  await box().fill([`${text} [fake-scenario:oide-invoke]`, ...calls].join('\n'));
  await panel().getByRole('button', { name: 'Send', exact: true }).tap();
}
const approve = async (title: string) => {
  const { meta } = (await invoke('artifacts.get', { id: boardId })) as { meta: { version: number } };
  return `fake-cards-approve: ${JSON.stringify({ boardId, cardIds: [cards[title]], version: meta.version })}`;
};
const columnOf = async (title: string) => {
  const { content } = (await invoke('artifacts.get', { id: boardId })) as { content: string };
  const board = JSON.parse(content) as { columns: Array<{ id: string; name: string }>; cards: Array<{ id: string; column: string }> };
  return board.columns.find((c) => c.id === board.cards.find((k) => k.id === cards[title])?.column)?.name;
};

/** An event as the server sends it. */
const fromServer = (event: string, payload: unknown) =>
  page.evaluate((data) => (window as unknown as { stream: EventSource }).stream.dispatchEvent(new MessageEvent('message', { data })), JSON.stringify({ event, payload }));

/** Wholly in the window, no text cut off, and every button of it on top under a finger. */
async function expectWhole(line: Locator): Promise<void> {
  await expect(line).toBeInViewport({ ratio: 0.999 });
  const r = await rect(line);
  expect(r.x).toBeGreaterThanOrEqual(0);
  expect(r.x + r.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(await line.evaluate((el) => [el, ...el.querySelectorAll('*')].every((e) => e.scrollWidth <= e.clientWidth + 1 || getComputedStyle(e).overflowX === 'visible'))).toBe(true);
  for (const b of await line.getByRole('button').all()) {
    await expectFingerSize(b);
    expect(
      await b.evaluate((el) => {
        const at = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2));
      }),
    ).toBe(true);
  }
}

/** None of them covers another. */
async function expectApart(...all: Locator[]): Promise<void> {
  const boxes = await Promise.all(all.map(rect));
  boxes.sort((a, b) => a.y - b.y);
  for (const [i, b] of boxes.entries()) if (i) expect(b.y).toBeGreaterThanOrEqual(boxes[i - 1]!.y + boxes[i - 1]!.height);
}

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-phone-orch-');
  ctx = await launchWebApp(
    { OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo, OIDE_E2E_STT: SAYS },
    { phone: true, browserArgs: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`] },
  );
  page = ctx.page;
  page.setDefaultTimeout(15_000);
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  await opened;
  const board = (await invoke('artifacts.create', { title: 'Phone board', kind: 'board', location: 'app-data' })) as { id: string };
  boardId = board.id;
  const titles = [LONG, SHORT, ...DRIVEN];
  const added = (await invoke('artifacts.boardApply', { id: boardId, ops: titles.map((title) => ({ op: 'add_card', title, column: 'Proposed' })) })) as { results: Array<{ cardId?: string }> };
  titles.forEach((title, i) => (cards[title] = added.results[i]!.cardId!));
  // `speakReplies` off: a countdown offers no download of the voice. `tapSend`: the test decides when a spoken request ends.
  await settings({ enabled: true, presentation: 'background', confirmSeconds: 15, driveSpeed: 'slow', speakReplies: false, tapSend: 'press' });
  await invoke('orchestrator.start');
  await page.addInitScript(() => {
    const Real = window.EventSource;
    window.EventSource = class extends Real {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        Object.assign(window, { stream: this });
      }
    };
    // Pinned as a sidebar on a wide window, in this browser.
    localStorage.setItem('oide.orchestrator.pinned', '1');
  });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Orchestrator, ready' })).toBeVisible({ timeout: 60_000 });
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test.beforeEach(() => resize(PHONE));

test('a pinned panel opens closed; a tap opens a sheet over the screen, without the keyboard and without a pin', async () => {
  await expect(page.getByRole('complementary', { name: 'Orchestrator' })).toHaveCount(0);
  await expect(panel()).toHaveCount(0);
  await openPanel();
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('SECTION');
  await expect(panel().getByRole('button', { name: /Pin/ })).toHaveCount(0);
  const [sheet, header, nav] = [await rect(panel()), await rect(topBar()), await rect(primaryNav(page))];
  expect(sheet).toMatchObject({ x: 0, width: PHONE.width });
  expect(Math.abs(sheet.y - header.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(sheet.y + sheet.height - nav.y)).toBeLessThanOrEqual(2);
  for (const what of ['Close', 'Back', 'the bottom bar']) {
    await openPanel();
    if (what === 'Close') await panel().getByRole('button', { name: 'Close the orchestrator panel' }).tap();
    else if (what === 'Back') {
      // The history follows what is open a moment later (lib/backStep.ts).
      await expect.poll(() => page.evaluate(() => (history.state as { oideBackSteps?: number } | null)?.oideBackSteps)).toBe(1);
      await page.goBack();
    }
    else await goToScreen(page, 'Artifacts');
    await expect(panel(), what).toBeHidden();
  }
  await goToScreen(page, 'Agents');
});

test('Enter adds a line and Send sends; the answer shows', async () => {
  await openPanel();
  await box().tap();
  await box().pressSequentially('One');
  await box().press('Enter');
  await box().pressSequentially('Two');
  await expect(box()).toHaveValue('One\nTwo');
  await ask(SAYS, 'fake-invoke: {"command":"projects.list"}');
  await expect(box()).toHaveValue('');
  await expect(lines().getByText(SAYS)).toBeVisible();
  await expect(lines().getByText('Done. projects.list: ok')).toBeVisible({ timeout: 60_000 });
  await phoneShot(page, AREA, 'chat');
});

test('everything of the panel is in reach at 390 and 360px, also with the keyboard open, and the chat stays at its end', async () => {
  await openPanel();
  for (const [size, keyboard] of [[PHONE, KEYBOARD], [SMALL_PHONE, SMALL_KEYBOARD]] as const) {
    await resize(size);
    const last = lines().locator('[data-line]').last();
    for (const s of [size, keyboard]) {
      if (s === keyboard) await box().tap();
      await resize(s);
      await expect(primaryNav(page)).toHaveCount(s === keyboard ? 0 : 1);
      // The keyboard leaves no room for the offer.
      await expect(setUpVoice()).toHaveCount(s === keyboard ? 0 : 1);
      await expectPanelFits();
      await expectFieldText(panel());
      await expect(last).toBeInViewport({ ratio: 0.99 });
      for (const name of ['Close the orchestrator panel', 'Talk to the orchestrator', 'Send']) {
        await expect(panel().getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 0.99 });
        await expectFingerSize(panel().getByRole('button', { name, exact: true }));
      }
      const next = panel().getByRole('radiogroup', { name: 'Next request' });
      await expect(next).toBeInViewport({ ratio: 0.99 });
      expect(await next.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'Next request fits').toBe(true);
      await phoneShot(page, AREA, s === keyboard ? 'chat-keyboard' : 'chat-all');
    }
    // The keyboard closes before the window gets another width, as on a phone.
    await box().blur();
    await resize(size);
  }
});

test('a question and a permission prompt are read and answered in the panel, also in a low window', async () => {
  await openPanel();
  await box().fill('Run the tests. [fake-scenario:research-question]');
  await panel().getByRole('button', { name: 'Send', exact: true }).tap();
  const form = panel().getByRole('form', { name: 'Question from the agent' });
  await expect(form).toBeVisible({ timeout: 60_000 });
  for (const size of [KEYBOARD, SMALL_PHONE, PHONE]) {
    await resize(size);
    await expectPanelFits();
    await expect(panel().getByRole('button', { name: 'Stop', exact: true })).toBeInViewport({ ratio: 0.99 });
    await phoneShot(page, AREA, 'question');
  }
  await form.getByRole('radio').first().tap();
  await form.getByRole('button', { name: 'Send answer' }).tap();
  await expect(form).toBeHidden({ timeout: 30_000 });
  // It goes on with the answer, and asks to write what it found.
  const prompt = panel().getByRole('group', { name: 'Permission request' });
  await expect(prompt).toBeVisible({ timeout: 60_000 });
  for (const size of [KEYBOARD, SMALL_PHONE, PHONE]) {
    await resize(size);
    await expectPanelFits();
    await phoneShot(page, AREA, 'permission');
  }
  await prompt.getByRole('button', { name: 'Deny' }).tap();
  await expect(prompt).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Orchestrator, ready' })).toBeVisible({ timeout: 60_000 });
});

// Open with Speak replies on, so the countdown's line asks for the voice; closed with it off, so nothing does.
for (const [where, title, speakReplies] of [['open', LONG, true], ['closed', SHORT, false]] as const) {
  test(`a countdown with the panel ${where}: all of it in view, one offer of a voice at most, no key named, and a tap on Cancel stops it`, async () => {
    await settings({ speakReplies });
    await ask(`Approve ${title}.`, await approve(title));
    if (where === 'closed') await closePanel();
    const pill = pills();
    await expect(pill).toBeVisible({ timeout: 60_000 });
    await expect(pill).toContainText(title);
    expect(await pill.innerText()).not.toMatch(/Esc/);
    if (where === 'open') {
      // The panel offers the voice already, so the line that could not be spoken does not.
      await expect(setUpVoice()).toBeVisible();
    }
    for (const size of [SMALL_PHONE, KEYBOARD, PHONE]) {
      await resize(size);
      await expectWhole(pill);
      expect(await rect(pill)).toMatchObject({ x: 8, width: size.width - 16 });
      if (where === 'open') await expectApart(pill, box());
      await expect(voiceOffer()).toHaveCount(0);
      expect(await setUpVoice().count()).toBeLessThanOrEqual(where === 'open' ? 1 : 0);
    }
    await phoneShot(page, AREA, `countdown-panel-${where}`);
    await pill.getByRole('button', { name: 'Cancel' }).tap();
    await expect(pill).toBeHidden();
    if (where === 'open') await expect(panel()).toBeVisible();
    await openPanel();
    await expect(lines().getByText('cards_approve: cancelled').last()).toBeVisible({ timeout: 30_000 });
    expect(await columnOf(title)).toBe('Proposed');
  });
}

test('a drive closes the panel to show the screen, its banner wraps, and a tap on Stop ends it', async () => {
  await settings({ presentation: 'drive' });
  await goToScreen(page, 'Agents');
  await ask('Move the cards.', ...DRIVEN.map((t) => `fake-invoke: ${JSON.stringify({ command: 'artifacts.boardApply', input: { id: boardId, ops: [{ op: 'move_card', cardId: cards[t], column: 'Approved' }] } })}`));
  await expect(banner()).toContainText('The orchestrator is driving', { timeout: 60_000 });
  await expect(panel()).toBeHidden();
  await expect(page.locator('[data-screen="artifacts"]')).toBeVisible();
  await expectWhole(banner());
  await phoneShot(page, AREA, 'banner');
  await banner().getByRole('button', { name: 'Stop' }).tap();
  await expect(banner()).toBeHidden({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Orchestrator, ready' })).toBeVisible({ timeout: 30_000 });
  expect(await columnOf(DRIVEN.at(-1)!)).toBe('Proposed');
});

test('a drive, a countdown and a voice line at once stand apart, with the panel closed and open; no line names a key', async () => {
  await goToScreen(page, 'Agents');
  await closePanel();
  await topBar().getByRole('button', { name: 'Talk to the orchestrator' }).tap();
  await expect(voice()).toContainText(SAYS, { timeout: 20_000 });
  await expectWhole(voice().filter({ has: page.getByRole('button') }));
  await phoneShot(page, AREA, 'voice-line');
  await fromServer('orchestrator.event', { kind: 'drive', state: 'driving' });
  await fromServer('orchestrator.event', { kind: 'drive', state: 'paused' });
  await fromServer('orchestrator.event', { kind: 'confirm', id: 'confirm-e2e', for: 'command', label: `Approve "${LONG}" for work`, seconds: 15 });
  await expect(banner()).toContainText('You have the window. It goes on in the background.');
  for (const where of ['closed', 'open']) {
    if (where === 'open') await openPanel();
    for (const size of [SMALL_PHONE, KEYBOARD, PHONE]) {
      await resize(size);
      for (const line of [banner(), pills(), voice()]) {
        await expectWhole(line);
        expect(await line.innerText()).not.toMatch(/Esc|Ctrl/);
      }
      await expectApart(banner(), voice(), pills());
      expect((await rect(banner())).y).toBeGreaterThanOrEqual((await rect(topBar())).height);
      await phoneShot(page, AREA, `all-lines-panel-${where}`);
    }
  }
  await fromServer('orchestrator.event', { kind: 'confirm-ended', id: 'confirm-e2e', outcome: 'cancelled' });
  await fromServer('orchestrator.event', { kind: 'drive', state: 'off' });
  await voice().getByRole('button', { name: 'Cancel' }).tap();
  await expect(voice()).toBeHidden();
});

test('a countdown for a long command: its last line can be scrolled to, and the ring, Cancel and Now stay in view', async () => {
  const command = [...Array.from({ length: 40 }, (_, i) => `echo step ${i} ${'and a long argument '.repeat(4)}`), 'sudo rm -rf /srv/data'].join('\n');
  const label = `Allow Run ${command.replace(/\s+/g, ' ').slice(0, 115)}… for ${SHORT}`;
  await fromServer('orchestrator.event', { kind: 'confirm', id: 'confirm-long', for: 'permission', label, command, seconds: 15 });
  const pill = pills();
  const text = pill.getByRole('region', { name: 'All of what it asks for' });
  for (const where of ['closed', 'open']) {
    await (where === 'open' ? openPanel() : closePanel());
    for (const size of [SMALL_PHONE, KEYBOARD, PHONE, { width: 1280, height: 800 }]) {
      await resize(size);
      if (size.width < 700) await expectWhole(pill);
      await expect(pill).toBeInViewport({ ratio: 0.999 });
      for (const part of [pill.getByRole('progressbar'), ...(await pill.getByRole('button').all())]) await expect(part).toBeInViewport({ ratio: 0.999 });
      expect(await text.evaluate((el) => el.clientHeight)).toBeGreaterThan(60);
      // To the end: the last line of the command is the last line of the box.
      expect(await text.evaluate((el) => (el.scrollTo(0, el.scrollHeight), el.scrollTop > 0 && el.textContent!.endsWith('\nsudo rm -rf /srv/data')))).toBe(true);
      await phoneShot(page, AREA, `countdown-command-panel-${where}`);
    }
    await resize(PHONE);
  }
  await fromServer('orchestrator.event', { kind: 'confirm-ended', id: 'confirm-long', outcome: 'cancelled' });
  await expect(pill).toBeHidden();
});

test('at 1280px the pinned panel is back at its width, and unpinned it hangs under its button', async () => {
  await closePanel();
  await resize({ width: 1280, height: 800 });
  const pinned = page.getByRole('complementary', { name: 'Orchestrator' });
  await expect(pinned).toBeVisible();
  expect(await rect(pinned)).toMatchObject({ width: 380 });
  await pinned.getByRole('button', { name: 'Unpin the orchestrator sidebar' }).tap();
  expect(await rect(panel())).toMatchObject({ width: 400, height: 560 });
});

test('no console errors', () => {
  expect(ctx.consoleErrors).toEqual([]);
});
