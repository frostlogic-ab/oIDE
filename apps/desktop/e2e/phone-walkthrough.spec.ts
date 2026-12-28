import { expect, test, type Locator, type Page } from '@playwright/test';
import type { AgentSummary } from '@oide/protocol';
import { hardToTap, outOfReach, phoneShot, smallFields, touch } from './phone';
import { mockMarketplace } from './marketplace-mock';
import { answerUsage } from './usage-data';
import { findChromium } from '../src/server/chromium';
import { AGENTS, BILLING, BOARD, clearToasts, DESIGN, DOC, DOCS, fillAgents, fillLibrary, launchWalk, MOBILE, openProject, READY_CARD, SHOP, WAREHOUSE, WHITEBOARD, type Walk } from './walkthrough-data';

/**
 * Every screen, sheet, dialog, menu and overlay at phone size, by touch only, with a full profile (walkthrough-data.ts), and
 * eight tasks from start to end (wiki phone.md › What is still wrong). Each `look` saves a picture in
 * `test-results/phone/walkthrough` and fails on a control out of reach, a field under 16px or a target under 44px that
 * `KNOWN` does not list. What another phone spec already photographs is not repeated: the table in phone.md says which.
 * The tests share one server and stand in the order they need: the tasks, which change things, come last.
 */

const SIZES = {
  phone: { width: 390, height: 844 },
  small: { width: 360, height: 800 },
  turned: { width: 844, height: 390 },
  /** With the on-screen keyboard open. */
  keyboard: { width: 390, height: 420 },
};
type Size = keyof typeof SIZES;
const ALL: Size[] = ['phone', 'small', 'turned', 'keyboard'];
const WITH_KEYBOARD: Size[] = ['phone', 'keyboard'];

/** What the checks find and the walkthrough (card c_z8am1pc2hp) did not fix. `card`: the card on the board, or why it is fine as it is. */
const CUT_OFF = 'cut off by a box that does not scroll to it';
const TURNED = 'c_acw1symb06: a turned phone gets the desktop layout';
const OPENS_BY_CARD = 'fine: a tap anywhere on a card opens it, not only on its title';
/** The board's cards by title (walkthrough-data.ts), up to where a fault cuts the name. */
const CARD = '(Show the totals on the receipt|Round the search|Speed up why a payment was refused|Explain the emails) \\(\\d+\\)|Export the usage table as a file people can open in a spread|Translate saved cards at checkout, with every state a card c';
const KNOWN: Array<{ shot: RegExp; fault: RegExp; card: string }> = [
  { shot: /-844x390$/, fault: new RegExp(`^button "Notifications": ${CUT_OFF}`), card: TURNED },
  { shot: /^(board|design|doc|whiteboard)-844x390$/, fault: new RegExp(`^(textarea "Message a new agent for this artifact"|button "(Attach artifact|Attach file|Photo from this device|Sketch|Start the agent)"): ${CUT_OFF}`), card: TURNED },
  { shot: /^orchestrator-844x390$/, fault: new RegExp(`^(textarea "Message the orchestrator"|button "(Talk to the orchestrator|Send)"): ${CUT_OFF}`), card: TURNED },
  { shot: /^design-844x390$/, fault: new RegExp(`^button "(CommentC|SelectV|LayersAlt\\+1|Insert (Button|Divider|Image…|Input))": ${CUT_OFF}`), card: TURNED },
  { shot: /^whiteboard-844x390$/, fault: new RegExp(`^button "": ${CUT_OFF}`), card: `${TURNED} (a button of Excalidraw's own)` },
  { shot: /^files-editor-844x390$/, fault: new RegExp(`^button "(Error: Property expectedLn 1|Fix with an agent)": ${CUT_OFF}`), card: TURNED },
  { shot: /^files-terminal-844x390$/, fault: new RegExp(`^button "(Close README.md|README.md, preview)": ${CUT_OFF}`), card: TURNED },
  { shot: /^marketplace-844x390$/, fault: new RegExp(`^button "(Built in|git\\.(commit|push): asks first|git\\.worktree: read only)": ${CUT_OFF}`), card: TURNED },
  { shot: /^review-844x390$/, fault: new RegExp(`^button "(Merge into main|Open pull request|Request a review|Send feedback to agent)": ${CUT_OFF}`), card: TURNED },
  { shot: /^source-control-844x390$/, fault: new RegExp(`^(a "Review |button "More actions for ).*": ${CUT_OFF}`), card: TURNED },
  { shot: /^(board|board-search|task-card-3)-(390x844|360x800)$/, fault: new RegExp(`^button "(${CARD})": (18|36)px high$`), card: OPENS_BY_CARD },
  { shot: /^design-on-cards-390x844$/, fault: /^(a "Export the usage table as a file people can open in a spread"|button "and 3 more"): 15px high$/, card: 'c_kmgbotx59o: the links to the cards of a design' },
  { shot: /^focus-(slash|artifact-picker)-390x844$/, fault: /^button "(Actions for this message|Jump to latest)": covered by/, card: 'fine: the list lies over the transcript while it is open' },
  { shot: /^focus-sketch(-drawn)?-390x844$/, fault: new RegExp(`^button "": ${CUT_OFF}`), card: "c_sbfhfxxubr: the last button of the sketch's toolbar" },
  { shot: /^(review-(diff|comment)|task-merge-2)-390x844$/, fault: /^button "Comment on line \d+": 32px high$/, card: 'fine: a diff row is 32px (wiki screen-review.md); a tap on the line itself does the same' },
];

let walk: Walk;
let page: Page;

test.describe.configure({ timeout: 180_000 });

const main = () => page.getByRole('main');
const dialog = (name?: string) => (name ? page.getByRole('dialog', { name }) : page.getByRole('dialog').last());
const button = (name: string | RegExp, root: Page | Locator = page) => root.getByRole('button', { name, exact: typeof name === 'string' });
const menuItem = (name: string | RegExp) => page.getByRole('menuitem', { name });
const starting = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
const slug = (text: string) => text.toLowerCase().replace(/[^a-z]+/g, '-');
/** Pictures wait for what fades or slides in. */
const settle = (ms = 300) => page.waitForTimeout(ms);

/** Puts a menu or a list away as a finger does: a tap beside it, on nothing that does something. */
async function tapBeside(open: Locator): Promise<void> {
  const box = (await open.boundingBox())!;
  const at = await page.evaluate(({ x, y, width, height }) => {
    const inside = [...document.querySelectorAll('[aria-modal="true"]')].filter((el) => el.checkVisibility()).at(-1) ?? document.body;
    const free = (left: number, top: number) => {
      const el = document.elementFromPoint(left, top);
      return !!el && inside.contains(el) && !el.closest('button, a, input, textarea, select, label, iframe, canvas, summary, [role="button"], [role="treeitem"], [role="tab"], [role="link"], [tabindex="0"]');
    };
    for (let top = 16; top < innerHeight - 16; top += 8)
      for (let left = 16; left < innerWidth - 16; left += 8) {
        if (left > x - 16 && left < x + width + 16 && top > y - 16 && top < y + height + 16) continue;
        // The browser gives a tap to what is a few pixels from the finger.
        if ([0, -14, 14].every((dx) => [0, -14, 14].every((dy) => free(left + dx, top + dy)))) return { x: left, y: top };
      }
    return null;
  }, box);
  expect(at, 'a free place beside it').not.toBeNull();
  await page.touchscreen.tap(at!.x, at!.y);
  await expect(open).toBeHidden();
}
const menu = () => page.getByRole('menu').last();

/** The app follows the visible window a moment after it changed (lib/viewport.ts). */
async function resize(size: Size): Promise<void> {
  const { width, height } = SIZES[size];
  await page.setViewportSize({ width, height });
  await expect.poll(() => page.locator('#root').evaluate((el) => el.getBoundingClientRect().height)).toBe(height);
}

/** What lies on top: a menu, a dialog, or the page. */
async function onTop(): Promise<Locator> {
  for (const selector of ['[role="menu"]:visible', '[aria-modal="true"]:visible']) if (await page.locator(selector).count()) return page.locator(selector).last();
  return page.locator('body');
}

/** A picture in each size, and the checks. `scope`: a sheet that is not modal. */
async function look(name: string, { sizes = ['phone'], scope, toasts = false }: { sizes?: Size[]; scope?: Locator; toasts?: boolean } = {}): Promise<void> {
  for (const size of sizes) {
    const { width, height } = SIZES[size];
    await resize(size);
    await settle(150);
    if (!toasts) await clearToasts(page);
    await phoneShot(page, 'walkthrough', name);
    const top = scope ?? (await onTop());
    const faults = await outOfReach(top);
    if (size === 'phone' || size === 'small') faults.push(...(await smallFields(top)), ...(await hardToTap(top)));
    const shot = `${name}-${width}x${height}`;
    // A toast lies over the screen until it goes.
    const fine = (f: string) => (toasts && f.includes('covered by')) || KNOWN.some((k) => k.shot.test(shot) && k.fault.test(f));
    expect.soft(faults.filter((f) => !fine(f)), shot).toEqual([]);
  }
  await resize('phone');
}

/** The rest of a long screen or sheet, a picture for each window of it after the first: `name-p2`, `name-p3`, … */
async function pages(name: string, scope: Locator, most = 4): Promise<void> {
  await clearToasts(page);
  const box = await scope.evaluateHandle((root) => {
    const up: Element[] = [];
    for (let el: Element | null = root; el; el = el.parentElement) up.push(el);
    const scrolls = [...up, ...root.querySelectorAll('*')].filter((el) => el.checkVisibility() && el.clientWidth > 200 && el.scrollHeight > el.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(el).overflowY));
    return scrolls.sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0] ?? root;
  });
  for (let i = 1; i < most; i++) {
    const more = await box.evaluate((el, at) => {
      const step = el.clientHeight - 60;
      el.scrollTop = at * step;
      return el.scrollTop > (at - 1) * step + 40;
    }, i);
    if (!more) break;
    await settle(150);
    await phoneShot(page, 'walkthrough', `${name}-p${i + 1}`);
  }
  await box.evaluate((el) => (el.scrollTop = 0));
}

const bar = (name: string) => page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: starting(name) }).tap();
async function go(name: string): Promise<void> {
  if (['Agents', 'Artifacts', 'Source control', 'Autopilot'].includes(name)) await bar(name);
  else {
    await bar('More');
    await button(starting(name), dialog('More')).tap();
  }
  await settle(500);
}
async function openAgent(title: string): Promise<void> {
  await go('Agents');
  await main().getByRole('radio', { name: 'Line' }).tap();
  await main().getByRole('button', { name: starting(title) }).last().tap();
  await expect(page.locator('[data-screen="focus"]')).toBeVisible();
  await settle(400);
}
async function agentMenu(item: string | RegExp): Promise<void> {
  await button('More actions', main()).tap();
  await page.getByRole('menu', { name: 'More actions' }).getByRole('menuitem', { name: item }).tap();
  await settle(400);
}
async function openArtifact(title: string): Promise<void> {
  await go('Artifacts');
  await page.getByRole('tabpanel', { name: 'Artifacts' }).locator('button[aria-pressed]').filter({ hasText: title }).tap();
  await settle(1000);
}
const openSettings = async () => {
  await go('Settings');
  await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible();
};
const reviewPart = async (name: string) => {
  await page.getByRole('radiogroup', { name: 'Part of the review' }).getByRole('radio', { name: starting(name) }).tap();
  await settle(400);
};
async function openReview(title: string): Promise<void> {
  await go('Source control');
  await main().getByRole('link', { name: starting(`Review ${title}`) }).tap();
  await settle(1000);
}
/** An event as the server sends it. */
const fromServer = (event: string, payload: unknown) =>
  page.evaluate((data) => (window as unknown as { stream: EventSource }).stream.dispatchEvent(new MessageEvent('message', { data })), JSON.stringify({ event, payload }));
/** Answers one command of the page another way than the server, until the function it returns is called. */
async function answer(command: string, change: (value: never) => unknown): Promise<() => Promise<void>> {
  const url = '**/_oide/invoke';
  const handler: Parameters<Page['route']>[1] = async (route) => {
    if ((route.request().postDataJSON() as { command?: string }).command !== command) return route.fallback();
    const response = await route.fetch();
    const result = (await response.json()) as { ok: boolean; value: never };
    await route.fulfill({ response, json: { ...result, value: change(result.value) } });
  };
  await page.route(url, handler);
  return () => page.unroute(url, handler);
}
/** Answers one command itself: the server does not hear of it. */
async function instead(command: string, value: unknown): Promise<() => Promise<void>> {
  const url = '**/_oide/invoke';
  const handler: Parameters<Page['route']>[1] = (route) =>
    (route.request().postDataJSON() as { command?: string }).command === command ? route.fulfill({ json: { ok: true, value } }) : route.fallback();
  await page.route(url, handler);
  return () => page.unroute(url, handler);
}
/** A question or dialog: its picture, then away with the button that changes nothing. */
async function ask(open: Locator, name: string, { sizes, no = 'Cancel' }: { sizes?: Size[]; no?: string | RegExp } = {}): Promise<void> {
  await open.tap();
  await expect(dialog()).toBeVisible();
  await settle(450);
  await look(name, { ...(sizes ? { sizes } : {}), scope: dialog() });
  await button(no, dialog()).first().tap();
  await settle();
}

test.beforeAll(async () => {
  walk = await launchWalk({
    // With a browser on the server, as the Docker image has: a design's Export is offered.
    env: { OIDE_VAULT_PREVIEW: '1', OIDE_E2E_STT: 'List the projects.', OIDE_WEB_CHROMIUM: findChromium(process.env.OIDE_WEB_CHROMIUM, process.platform) ?? 'off' },
    browserArgs: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  page = walk.page;
  for (const name of [SHOP, BILLING, DOCS, WAREHOUSE]) await openProject(walk, name);
  await fillLibrary(walk);
  await fillAgents(walk);
  await page.addInitScript(() => {
    const Real = window.EventSource;
    window.EventSource = class extends Real {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        Object.assign(window, { stream: this });
      }
    };
  });
});
test.afterAll(() => walk?.close());

// Each test starts on Agents with nothing open.
test.beforeEach(async () => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.setViewportSize(SIZES.phone);
  await page.reload();
  await expect(main().getByRole('button', { name: /^Projects: / })).toBeVisible({ timeout: 20_000 });
  await settle(400);
});

test('Agents, its sheets and menus', async () => {
  await look('agents-line', { sizes: ALL });
  await pages('agents-line', main());
  await button('Accept', main()).tap();
  await expect(button('Accept checks', dialog())).toBeVisible();
  await look('agents-accept-checks', { sizes: WITH_KEYBOARD });
  await button('Cancel', dialog()).tap();
  await settle();
  await button(starting('Actions for Plan the move'), main()).tap();
  await look('agents-row-menu');
  await tapBeside(menu());
  await button(starting(`Actions for ${AGENTS.wide}`), main()).tap();
  await ask(menuItem(/^Compact/), 'agents-compact', { sizes: WITH_KEYBOARD });
  await button('Show all', main()).tap();
  await look('agents-whole-request', { sizes: WITH_KEYBOARD });
  await main().getByRole('radio', { name: 'Tiles' }).tap();
  await look('agents-tiles', { sizes: ['phone', 'small'] });
  await pages('agents-tiles', main());
  await main().getByRole('radio', { name: /^Archived/ }).tap();
  await look('agents-archived');
  await button(/^Projects: /, main()).tap();
  await look('agents-projects', { sizes: ['phone', 'small'] });
  await button(`Actions for ${SHOP}`, dialog('Projects')).tap();
  await look('agents-project-menu');
  await ask(menuItem(/^Remove from oIDE/), 'agents-project-remove');
});

test('Agents: verified work that can merge from the Line', async () => {
  // Real checks wait for a quiet computer, so the page is told that they passed.
  const undo = await answer('agents.list', (list: AgentSummary[]) =>
    list.map((a) => (a.title === AGENTS.ready ? { ...a, verification: { state: 'verified', round: 0, maxRounds: 3, checks: 'passed', reviewer: 'off', startedAt: Date.now() - 60_000, finishedAt: Date.now() } } : a)),
  );
  await page.reload();
  await main().getByRole('radio', { name: 'Line' }).tap();
  const merge = button('Merge', main()).first();
  await expect(merge).toBeVisible({ timeout: 15_000 });
  await merge.scrollIntoViewIfNeeded();
  await look('agents-merge-card');
  // A tap just after the cards moved is ignored, so that it answers no other card.
  await settle(1000);
  await merge.tap();
  await expect(dialog()).toBeVisible();
  await look('agents-merge-ready', { sizes: WITH_KEYBOARD });
  await button('Cancel', dialog()).tap();
  await undo();
});

test('Agents and Focus: a video session, its take and Archive', async () => {
  // Only the desktop app exports a video; its sessions are in the same list, so a phone shows them.
  const undo = await answer('agents.list', (list: AgentSummary[]) =>
    list.map((a) =>
      a.title === AGENTS.stopped
        ? { ...a, purpose: 'video-export', videoExport: { artifactId: walk.artifacts[DESIGN], artifactTitle: DESIGN, options: { goal: 'Show the three plans', durationSec: 30, voice: null, aspect: 'portrait' }, folder: '/home/me/Videos/Pricing page', takes: [{ n: 1, path: '/home/me/Videos/Pricing page/take-1', at: Date.now() - 3_600_000 }] } }
        : a,
    ),
  );
  await page.reload();
  await main().getByRole('radio', { name: 'Tiles' }).tap();
  const play = button('Play take 1', main()).first();
  await expect(play).toBeVisible({ timeout: 15_000 });
  await ask(play, 'agents-video-take', { no: 'Close' });
  await openAgent(AGENTS.stopped);
  await look('focus-video-session');
  await button('More actions', main()).tap();
  await ask(menuItem(/^Archive/), 'focus-video-archive');
  await undo();
});

test('the frame: More, Status, the command bar, the shortcuts', async () => {
  await bar('More');
  await look('more');
  await button(/^Status/, dialog('More')).tap();
  await look('status', { sizes: ['phone', 'small'] });
  await pages('status', dialog('Status'));
  await button('Close', dialog('Status')).tap();
  await button(/run a command/, page.getByRole('banner')).tap();
  await look('command-bar', { sizes: WITH_KEYBOARD });
  await page.locator('input[role="combobox"]').fill('Keyboard shortcuts');
  await page.getByRole('option', { name: /Keyboard shortcuts/ }).first().tap();
  await look('shortcuts', { sizes: ['phone', 'small'] });
});

test('Focus: what each agent shows and asks', async () => {
  const states = ['wide', 'permission', 'question', 'plan', 'failed', 'limited', 'subagents', 'background', 'checks', 'stopped'] as const;
  for (const state of states) {
    await openAgent(AGENTS[state]);
    await look(state === 'wide' ? 'focus' : `focus-${state}`, { sizes: state === 'wide' ? ALL : state === 'permission' || state === 'question' ? WITH_KEYBOARD : ['phone'] });
  }
  await openAgent(AGENTS.subagents);
  await button(/^Open subagent/, main()).last().tap();
  await settle();
  await look('focus-subagent');
  await openAgent(AGENTS.background);
  await button(/^Open background command/, main()).first().tap();
  await settle();
  await look('focus-background-command');
  // The recording ends by itself; told that it still runs, the page offers Stop.
  const undo = await answer('agents.list', (list: AgentSummary[]) => list.map((a) => (a.title === AGENTS.background ? { ...a, backgroundCommands: a.backgroundCommands.map(({ endedAt: _, exitCode: __, ...c }) => ({ ...c, status: 'running' })) } : a)));
  await page.reload();
  await openAgent(AGENTS.background);
  await button(/^Open background command/, main()).first().tap();
  await settle();
  await ask(button(/^Stop background command/, main()), 'focus-stop-command');
  await undo();
});

test('an agent at work, and one in the queue', async () => {
  await walk.spawn(BILLING, AGENTS.running, 'Go [fake-scenario:slow]', 'running');
  await openAgent(AGENTS.running);
  await expect(button('Stop', main()).first()).toBeVisible();
  await look('focus-running');
  await walk.invoke('settings.update', { patch: { agents: { maxRunning: 1 } } });
  await walk.spawn(WAREHOUSE, AGENTS.queued, 'finish it', 'queued');
  await go('Agents');
  await main().getByRole('button', { name: starting(AGENTS.queued) }).last().scrollIntoViewIfNeeded();
  await look('agents-queued');
  await openAgent(AGENTS.queued);
  await look('focus-queued');
  await walk.invoke('settings.update', { patch: { agents: { maxRunning: 12 } } });
});

test('Focus: its menus, list, Inspector and dialogs', async () => {
  await openAgent(AGENTS.wide);
  await button('More actions', main()).tap();
  await look('focus-more');
  await menuItem('Find in transcript').tap();
  await page.keyboard.type('header');
  await look('focus-find', { sizes: WITH_KEYBOARD });
  await button('Close find').tap();
  await button(/^Permission mode/, main()).tap();
  await look('focus-mode-menu');
  await tapBeside(menu());
  await button('Actions for this message', main()).last().tap();
  await look('focus-message-menu');
  await tapBeside(menu());
  await button('Agents', main()).tap();
  await settle();
  await look('focus-list', { scope: page.getByRole('complementary', { name: 'Other agents' }) });
  await button('Close the agent list').tap();
  await agentMenu(/^Rename/);
  await look('focus-rename');
  // A tap elsewhere keeps the title.
  await tapBeside(page.getByRole('textbox', { name: 'Agent title' }));
  await agentMenu(/^Compact/);
  await look('focus-compact', { sizes: WITH_KEYBOARD });
  await button('Cancel', dialog()).tap();
  await agentMenu('Inspector');
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  for (const tab of await inspector.getByRole('tab').all()) {
    const name = slug((await tab.innerText()).trim());
    await tab.tap();
    await settle(name === 'terminal' ? 1500 : 300);
    await look(`focus-inspector-${name}`, { scope: inspector });
  }
  await button('Close the inspector').tap();
});

test('Focus: what a message takes with it', async () => {
  await openAgent(AGENTS.wide);
  const field = main().getByRole('combobox').or(main().getByRole('textbox')).last();
  await field.tap();
  await field.fill('/');
  await settle();
  await look('focus-slash', { sizes: WITH_KEYBOARD, scope: page.locator('body') });
  await field.fill('');
  await button('Attach artifact', main()).tap();
  await settle();
  await look('focus-artifact-picker', { sizes: WITH_KEYBOARD, scope: page.locator('body') });
  await tapBeside(dialog('Attach artifacts'));

  await button('Sketch', main()).tap();
  const sketch = dialog('Sketch');
  const pen = sketch.locator('[data-testid="toolbar-freedraw"]').locator('xpath=..');
  await expect(pen).toBeVisible({ timeout: 20_000 });
  await look('focus-sketch');
  await pen.tap();
  const cdp = await page.context().newCDPSession(page);
  const finger = (type: 'touchStart' | 'touchMove' | 'touchEnd', i = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: 120 + i * 12, y: 400 + i * 9 }] });
  await finger('touchStart');
  for (let i = 0; i < 10; i++) await finger('touchMove', i);
  await finger('touchEnd');
  await cdp.detach();
  await settle();
  await look('focus-sketch-drawn');
  await button('Cancel', sketch).tap();
  await look('focus-sketch-discard');
  await button(/^Discard/, dialog()).tap();

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('Photo from this device', main()).tap()]);
  await chooser.setFiles([
    { name: 'a-photo-of-the-whole-whiteboard-with-a-long-name.png', mimeType: 'image/png', buffer: png },
    { name: 'notes-from-the-meeting.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
  ]);
  await expect(button(/^Remove /, main())).toHaveCount(1);
  await expect(main().getByText(/^notes-from-the-meeting.txt: only/)).toBeVisible();
  await look('focus-attachments', { sizes: WITH_KEYBOARD });
  await button(/^Preview /, main()).first().tap();
  await look('focus-image-preview');
});

test('Spawn, its parts, a schedule and a draft', async () => {
  await button(/^Spawn agent/, main()).first().tap();
  const spawn = dialog('Spawn an agent');
  await expect(spawn).toBeVisible();
  await look('spawn', { sizes: ALL });
  await pages('spawn', spawn);
  const goal = 'Add a page that shows every saved card';
  await spawn.getByRole('textbox').first().fill(goal);
  await button(/Artifact, file or URL/, spawn).tap();
  await look('spawn-context', { sizes: WITH_KEYBOARD });
  await button('Cancel', spawn.getByRole('group', { name: 'Add context' })).tap();
  for (const part of ['Advanced model settings', 'Advanced techniques']) {
    await button(starting(part), spawn).tap();
    await settle();
    await look(slug(`spawn ${part}`));
    await pages(slug(`spawn ${part}`), spawn);
    await button(starting(part), spawn).tap();
  }
  await button(/^Save as schedule/, spawn).tap();
  await look('schedule', { sizes: ['phone', 'small', 'keyboard'] });
  await button('Cancel', dialog('Save as schedule')).tap();
  await button('Minimize', spawn).tap();
  await settle();
  await look('spawn-draft');
  await button(new RegExp(goal)).first().tap();
  await button('Close', spawn).tap();
  await look('spawn-discard');
  await button(/^Discard/).last().tap();
});

test('Source control and its dialogs', async () => {
  await go('Source control');
  await expect(button('Commit…', main())).toBeVisible();
  await settle(800);
  await look('source-control', { sizes: ALL });
  await pages('source-control', main(), 6);
  const cancelled = async (open: Locator, name: string) => {
    await open.tap();
    await settle(500);
    await look(name, { sizes: WITH_KEYBOARD });
    await button('Cancel', dialog()).tap();
    await settle();
  };
  await cancelled(button('Commit…', main()), 'source-control-commit');
  await cancelled(button(/^Revert changes/, main()), 'source-control-revert');
  await cancelled(button(/^Rebase or merge/, main()), 'source-control-diverged');
  // The docs' two sides do not conflict: the page is told that they do.
  const sync = await walk.invoke('git.sync', { projectId: walk.projects[DOCS]!.id });
  const undo = await instead('git.pullDiverged', { sync, conflicts: ['README.md', 'packages/checkout-and-payments/src/providers/very-long-folder-name/a-file-with-a-long-name.ts'], pushed: false });
  await button(/^Rebase or merge/, main()).tap();
  await settle(500);
  await button(/^Rebase/, dialog()).tap();
  await expect(dialog().getByText(/conflicts in 2 files/)).toBeVisible();
  await look('source-control-conflicts');
  await button('Close', dialog()).tap();
  await undo();
  await button(new RegExp(`^Switch branch in ${BILLING.slice(0, 7)}`), main()).tap();
  await settle(500);
  await look('source-control-branch', { sizes: WITH_KEYBOARD });
  await button('Cancel', dialog()).tap();
  await button(`More actions for ${AGENTS.stopped}`, main()).tap();
  await look('source-control-row-menu');
  await menuItem(/^Remove worktree/).tap();
  await look('source-control-remove-worktree');
  await button('Cancel', dialog()).tap();
});

test('Review: files, diff, a comment, the summary and Merge', async () => {
  await openReview(AGENTS.ready);
  await look('review', { sizes: ALL });
  await button('More for committed.txt').tap();
  await look('review-file-menu');
  await tapBeside(menu());
  await reviewPart('Diff');
  await look('review-diff', { sizes: WITH_KEYBOARD });
  await page.getByText('committed by the agent').first().tap();
  await settle();
  await look('review-comment', { sizes: WITH_KEYBOARD });
  await page.keyboard.type('Say the date in the reader');
  await button('Cancel', main()).last().tap();
  await settle();
  await look('review-comment-discard');
  await button('Throw away', dialog()).tap();
  await reviewPart('Summary');
  await look('review-summary');
  await pages('review-summary', page.locator('#root'));
  await button('Merge into main').tap();
  await settle();
  await look('review-merge', { sizes: WITH_KEYBOARD });
  await button('Cancel', dialog()).tap();
});

test('Review: a merge that conflicts, the evidence and Compare with design', async () => {
  const files = ['README.md', 'packages/checkout-and-payments/src/providers/very-long-folder-name/a-file-with-a-long-name.ts'];
  const shot = { mediaType: 'image/png', dataBase64: (await page.screenshot()).toString('base64'), width: 390, height: 844, pageWidth: 390 };
  // The fake CLI has no pictures to hand over, and its work merges: the page is told otherwise.
  await answer('agents.list', (list: AgentSummary[]) =>
    list.map((a) => (a.title === AGENTS.ready && a.review ? { ...a, review: { ...a.review, evidence: [{ id: `ev-${'a'.repeat(24)}`, caption: 'Pricing at 390px: matches index.html' }, { id: `ev-${'b'.repeat(24)}`, caption: '' }] } } : a)),
  );
  await instead('review.evidence', shot);
  await instead('review.designs', [{ status: 'available', id: walk.artifacts[DESIGN], title: DESIGN, version: 2, pages: ['index.html', 'questions.html'] }, { status: 'deleted', id: 'gone' }]);
  await instead('review.designShot', { ...shot, version: 2 });
  await answer('git.predictMerge', (p: object) => ({ ...p, status: 'conflicts', files }));
  await instead('git.mergeLocal', { ok: false, conflicts: files });
  await page.reload();
  await openReview(AGENTS.ready);
  await reviewPart('Summary');
  await look('review-evidence');
  await ask(button(/^Open screenshot/).first(), 'review-evidence-image', { no: 'Close' });
  await button(/^Compare with design/).first().tap();
  await settle(500);
  await look('review-compare', { sizes: ['phone', 'small'] });
  await dialog().getByRole('radio', { name: 'Overlay' }).tap();
  await settle();
  await look('review-compare-overlay');
  await button('Close', dialog()).first().tap();
  await button(/^Merge into main/).tap();
  await settle();
  await look('review-merge-conflicts');
  await button('Merge anyway', dialog()).tap();
  await expect(dialog('The merge stopped on conflicts')).toBeVisible();
  await look('review-merge-stopped');
  await button('Close', dialog()).tap();
});

test('Files: the tree, search, an open file and a terminal', async () => {
  await go('Files');
  const tree = page.getByRole('tree');
  await expect(button(`New file in ${WAREHOUSE}`)).toBeVisible();
  await settle(500);
  await look('files', { sizes: ALL });
  await button(`Folder actions for ${WAREHOUSE}`).tap();
  await look('files-menu');
  await tapBeside(menu());
  await button(`New file in ${WAREHOUSE}`).tap();
  await look('files-new-file', { sizes: WITH_KEYBOARD });
  await button('Cancel', tree).tap();
  await button('Search in files').tap();
  await page.keyboard.type('checkout');
  await button('Toggle replace').tap();
  await settle(900);
  await look('files-search', { sizes: WITH_KEYBOARD });
  await button('Close search').tap();

  const file = (name: string) => tree.getByRole('treeitem', { name: new RegExp(name) }).first();
  if (!(await file('README').isVisible())) await tree.getByText(WAREHOUSE, { exact: true }).first().tap();
  await file('broken\\.json').tap();
  await expect(page.locator('.monaco-editor').first()).toBeVisible({ timeout: 20_000 });
  await settle(1500);
  await look('files-editor', { sizes: ALL });
  await button(/^File activity/).tap();
  await look('files-activity');
  await button(/^Close/, dialog()).first().tap();
  await walk.confirmed('settings.update', { patch: { editor: { autoSave: false } } });
  await page.locator('.monaco-editor').first().tap();
  await page.keyboard.type('x');
  await button('Tab actions').tap();
  await look('files-tab-menu');
  await menuItem('Close all').last().tap();
  await look('files-unsaved');
  await button("Don't save", dialog()).tap();
  await settle(500);

  await file('README').tap();
  await settle(1000);
  await look('files-markdown');
  await button('Back to the file tree').tap();
  await settle();
  await button(/^Actions for README/, tree).tap();
  await look('files-row-menu');
  await menuItem(/^Delete/).tap();
  await look('files-delete');
  await button('Cancel', dialog()).tap();
  await button('Terminal').tap();
  await settle(1500);
  await look('files-terminal', { sizes: ['phone', 'keyboard', 'turned'] });
  const line = (await page.locator('.oide-term').first().boundingBox())!;
  await touch(page, { x: line.x + 60, y: line.y + 60 }, { holdMs: 700 });
  await look('files-terminal-menu');
  await tapBeside(menu());
  await button('Hide the terminal panel').tap();
});

test('Files: Discard changes, and Stop a script that runs', async () => {
  await go('Files');
  await page.getByRole('button', { name: starting(BILLING), expanded: false }).tap();
  // The first README is the warehouse's, whose tree is open from the start.
  const readme = page.getByRole('treeitem', { name: /README/ }).nth(1);
  await expect(readme).toBeVisible();
  const row = (await readme.boundingBox())!;
  await touch(page, { x: row.x + 80, y: row.y + row.height / 2 }, { holdMs: 700 });
  await ask(menuItem(/^Discard/), 'files-discard');
  await page.getByRole('button', { name: starting(SHOP), expanded: false }).tap();
  await button('Run a script').tap();
  await look('files-run-menu');
  await menuItem(/^dev/).tap();
  await settle(1200);
  await ask(button(/^Close .*dev$/), 'files-stop-script');
  await button(/^Close .*dev$/).tap();
  await button('Stop and close', dialog()).tap();
  await expect(button(/^Close .*dev$/)).toHaveCount(0);
});

test('Artifacts: the grid, its menus and dialogs', async () => {
  await go('Artifacts');
  await look('artifacts', { sizes: ALL });
  await pages('artifacts', main());
  await button(/New artifact/).tap();
  await look('artifacts-new');
  await button(/claude.ai or Figma/, dialog()).tap();
  await look('artifacts-import', { sizes: WITH_KEYBOARD });
  await button('Cancel', dialog()).tap();
  await settle();
  const actions = async (item?: RegExp) => {
    await button(`Actions for ${DESIGN}`).tap();
    if (item) await menuItem(item).tap();
    await settle(400);
  };
  await actions();
  await look('artifacts-item-menu');
  await tapBeside(menu());
  for (const [item, name] of [[/^Move to folder/, 'move-folder'], [/^Move to repository/, 'move-repository'], [/^Delete/, 'delete']] as const) {
    await actions(item);
    await look(`artifacts-${name}`);
    await button('Cancel', dialog()).tap();
    await settle();
  }
  await actions(/^Details/);
  await look('artifacts-details');
  await button(/^Close/, dialog()).tap();
  await button('Actions for the folder Clients').tap();
  await look('artifacts-folder-menu');
  await tapBeside(menu());
  await button('New folder').tap();
  await look('artifacts-new-folder', { sizes: WITH_KEYBOARD });
  await tapBeside(page.getByRole('textbox', { name: 'Folder name' }));
  await button('Research…').tap();
  await look('artifacts-research', { sizes: WITH_KEYBOARD });
  await button('Cancel', dialog()).tap();
  await button('Select').tap();
  await page.getByRole('tabpanel', { name: 'Artifacts' }).getByText(DESIGN).first().tap();
  await look('artifacts-select');
  await ask(button(/^Delete/, main()).last(), 'artifacts-delete-selected');
});

test('Artifacts: the questions of its menus', async () => {
  await walk.invoke('artifacts.create', { title: 'How the checkout decides', kind: 'doc', projectId: walk.projects[SHOP]!.id, location: 'repo', content: '# Decisions' });
  await go('Artifacts');
  const pick = async (title: string, item: RegExp, name: string, sizes?: Size[]) => {
    await button(`Actions for ${title}`).tap();
    await ask(menuItem(item), name, sizes ? { sizes } : {});
  };
  await pick(DESIGN, /^Rename/, 'artifacts-rename', WITH_KEYBOARD);
  await pick('How the checkout decides', /^Move to Personal/, 'artifacts-move-personal');
  await pick('the folder Clients', /^Delete folder/, 'artifacts-delete-folder');
  await button(/New artifact/).tap();
  await dialog().getByRole('radio', { name: 'Design' }).tap();
  await dialog().getByRole('textbox').last().fill('A page with three plans and the questions people ask');
  await ask(button('Cancel', dialog()), 'artifacts-new-discard', { no: /^Discard/ });
});

test('a doc, a design and a whiteboard', async () => {
  const mode = (name: string) => page.getByRole('radio', { name }).tap();
  await openArtifact(DOC);
  await look('doc', { sizes: ALL });
  await button('Outline').tap();
  await look('doc-outline');
  await button('Close', dialog()).tap();
  await button(/^More actions for/).tap();
  await look('doc-more');
  await tapBeside(menu());
  await button(/^Comment/).tap();
  await page.getByText('What changed in this release').last().tap();
  await settle();
  await look('doc-comment', { sizes: WITH_KEYBOARD });
  await button('Cancel', dialog('Comment on the preview')).tap();
  await button(/^Comment/).first().tap();
  await mode('Code');
  await settle(1500);
  await look('doc-code');
  for (const name of ['History', 'Compare']) {
    await mode(name);
    await settle(600);
    await look(slug(`doc ${name}`));
  }
  await page.getByRole('radio', { name: /^Agent/ }).tap();
  await look('doc-agent', { sizes: WITH_KEYBOARD });

  await page.reload();
  await openArtifact(DESIGN);
  await look('design', { sizes: ALL });
  await button('Files').tap();
  await look('design-files');
  await button('Close', dialog()).tap();
  await button(/^Comment/).tap();
  await look('design-commenting');
  await button(/^Comment/).tap();
  await page.getByRole('radio', { name: /Canvas/ }).or(button(/Canvas/)).first().tap();
  await settle(900);
  await look('design-canvas');

  await page.reload();
  await openArtifact(WHITEBOARD);
  await expect(page.locator('.excalidraw').first()).toBeVisible({ timeout: 20_000 });
  await settle(1000);
  await look('whiteboard', { sizes: ALL });
});

test('a design: its menu, and a new frame on its canvas', async () => {
  await openArtifact(DESIGN);
  await button(/^More actions for/).tap();
  await look('design-more');
  await tapBeside(menu());
  await page.getByRole('radio', { name: /Canvas/ }).or(button(/Canvas/)).first().tap();
  await settle(900);
  await button('Add frame').first().tap();
  await look('design-add-frame', { sizes: WITH_KEYBOARD });
  await button('Cancel', dialog()).tap();
});

test('a design: its rules, cards, plan, export, unsaved edits and variants', async () => {
  const mode = (name: string | RegExp) => page.getByRole('radio', { name }).tap();
  const more = () => button(/^More actions for/).tap();
  const cards = Array.from({ length: 6 }, (_, i) => ({ boardId: walk.artifacts[BOARD], boardTitle: BOARD, cardId: `c${i}`, cardTitle: `${READY_CARD} (${i})`, column: i < 2 ? 'Shipped' : 'In progress', done: i < 2 }));
  const undo = await instead('artifacts.designCards', { cards, total: 6, done: 2 });
  await openArtifact(DESIGN);
  await look('design-on-cards');
  await ask(button(/^and 3 more/), 'design-cards', { no: 'Close' });
  await more();
  await ask(menuItem(/^Plan the build/), 'design-plan-build', { sizes: WITH_KEYBOARD, no: /^(Cancel|Close)/ });
  await undo();
  await mode(/^Agent/);
  await ask(button('Change design rules'), 'design-rules', { sizes: WITH_KEYBOARD, no: 'Close' });

  await mode(/^Design/);
  await mode(/Canvas/);
  await settle(900);
  await button(/^Frame options for/).first().tap();
  await look('design-frame-menu');
  await ask(menuItem(/^Custom/), 'design-frame-width', { sizes: WITH_KEYBOARD });

  await mode('Code');
  await settle(1500);
  await page.getByTestId('artifact-source-editor').tap();
  await page.keyboard.type('x');
  await settle();
  await more();
  await look('design-export-menu');
  await ask(menuItem(/^Download PNG/).first(), 'design-export-unsaved');
  await ask(button('Artifacts', page.getByTestId('artifact-header-row')), 'design-discard-edits', { no: 'Discard' });

  await walk.invoke('artifacts.writeFiles', {
    id: walk.artifacts[DESIGN],
    files: ['calm', 'bold'].map((v) => ({ path: `variants/${v}/index.html`, encoding: 'utf8', data: `<!doctype html><h1 style="font-size:40px">Plans, ${v}</h1><p>Three plans for every team.</p>` })),
    note: 'Two variants',
    baseVersion: 2,
  });
  await openArtifact(DESIGN);
  await mode(/^Variations/);
  await settle(600);
  await look('design-variants');
  await button('Comment on variant bold').tap();
  await settle(900);
  await page.frameLocator('iframe').last().getByRole('heading').tap();
  await dialog('Comment on the preview').getByRole('textbox').fill('Too loud');
  await button('Add', dialog('Comment on the preview')).tap();
  await mode(/^Variations/);
  await settle(600);
  await ask(button('Discard variant bold'), 'design-discard-variant', { no: 'Keep' });
});

test('an agent of a doc at work, and what a research record hands over', async () => {
  await answer('artifacts.list', (list: Array<{ title: string }>) => list.map((a) => (a.title === DOC ? { ...a, research: { question: 'What do couriers need from the release?' } } : a)));
  await answer('artifacts.get', (one: { meta: { title: string } }) => (one.meta.title === DOC ? { ...one, meta: { ...one.meta, research: { question: 'What do couriers need from the release?' } } } : one));
  await page.reload();
  await openArtifact(DOC);
  for (const [item, name] of [[/^Create design/, 'research-design'], [/^Write doc/, 'research-doc'], [/^Plan cards/, 'research-plan']] as const) {
    await button(/^More actions for/).tap();
    await ask(menuItem(item), name, { sizes: WITH_KEYBOARD, no: /^(Cancel|Close)/ });
  }
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.reload();
  await openArtifact(WHITEBOARD);
  await page.getByRole('radio', { name: /^Agent/ }).tap();
  await page.getByPlaceholder('What should change?').or(page.getByRole('textbox', { name: /Message a new agent/ })).first().fill('Draw the refund too [fake-scenario:slow]');
  await button('Start the agent').tap();
  await expect(button('Start the agent')).toHaveCount(0);
  await settle(1500);
  const end = button(/^End conversation|^End /).first();
  await ask(end, 'artifact-agent-stop');
  await end.tap();
  await button(/^Stop and/, dialog()).tap();
  await expect(button('Start the agent')).toBeVisible();
});

test('a board: a card, its menus and the dialogs', async () => {
  await openArtifact(BOARD);
  // With the keyboard open: `board-search`, `board-card-edit`. Without a field in focus the bottom bar stays, as in no real window.
  await look('board', { sizes: ['phone', 'small', 'turned'] });
  await button('Search cards').tap();
  await page.keyboard.type('saved');
  await settle();
  await look('board-search', { sizes: WITH_KEYBOARD });
  await button('Close search').tap();
  await button(READY_CARD).first().tap();
  await settle();
  await look('board-card', { sizes: ['phone', 'small', 'keyboard'] });
  await pages('board-card', dialog());
  await button('Edit', dialog()).tap();
  await look('board-card-edit', { sizes: WITH_KEYBOARD });
  await button('Cancel', dialog()).tap();
  await button('Close', dialog()).tap();
  await button(`Actions for ${READY_CARD}`).tap();
  await look('board-card-menu');
  await menuItem('Delete card').tap();
  await look('board-card-delete');
  await button('Cancel', dialog()).tap();
  await button('Column Proposed actions').tap();
  await look('board-column-menu');
  await tapBeside(menu());

  const more = async (item: string | RegExp) => {
    await button(/^More actions for/).tap();
    await menuItem(item).tap();
    await settle(450);
  };
  await button(/^More actions for/).tap();
  await look('board-more');
  await tapBeside(menu());
  await more(/^Plan with/);
  await look('board-plan', { sizes: WITH_KEYBOARD });
  await button(/^(Cancel|Close)/, dialog()).first().tap();
  await more('Columns and properties');
  await look('board-settings', { sizes: WITH_KEYBOARD });
  await dialog().getByRole('tab', { name: 'Columns' }).tap();
  await look('board-settings-columns');
  await button(/^Done/, dialog()).tap();
  await more(/^Sources/);
  await look('board-sources');
  await button(/^(Done|Cancel)/, dialog()).first().tap();
  await more('Autopilot readiness');
  await look('board-readiness');
  await pages('board-readiness', dialog(), 2);
});

test('a board: the questions before something is lost, and an image', async () => {
  await openArtifact(BOARD);
  await button('Column Proposed actions').tap();
  await ask(menuItem('Delete column'), 'board-column-delete');
  await button(READY_CARD).first().tap();
  await settle();
  await dialog().getByRole('textbox', { name: /comment/i }).fill('Is the order of the columns fixed?');
  await ask(button('Close', dialog()), 'board-card-discard', { no: 'Discard' });

  await button(READY_CARD).first().tap();
  await button('Edit', dialog()).tap();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), button('Add image', dialog()).tap()]);
  await chooser.setFiles([{ name: 'the-table-today.png', mimeType: 'image/png', buffer: await page.screenshot() }]);
  await settle(800);
  await button(/^Save/, dialog()).first().tap();
  const image = dialog().locator('img[data-card-image]');
  await expect(image).toBeVisible();
  await image.scrollIntoViewIfNeeded();
  await image.tap();
  await settle();
  await look('board-card-image');
  await button('Close', dialog()).tap();
  await button('Close', dialog()).tap();

  // Nobody works on this board's cards: the page is told that two agents do.
  await answer('artifacts.boardApply', (done: object) => ({ ...done, closed: [{ cardId: 'one', cardTitle: READY_CARD, how: 'moved', column: "Won't do", agents: [{ id: 'a1', title: AGENTS.permission, autopilot: true }, { id: 'a2', title: AGENTS.running, autopilot: false }] }] }));
  await button(`Actions for ${READY_CARD}`).tap();
  await menuItem('Move up').or(menuItem('Move down')).first().tap();
  await expect(dialog('Stop the agents working on these cards?')).toBeVisible();
  await look('board-stop-agents');
  await button('Keep', dialog()).tap();
});

test('Autopilot and its sheets', async () => {
  await go('Autopilot');
  await look('autopilot', { sizes: ALL });
  await pages('autopilot', main());
  await button(/^Dispatch/).tap();
  await look('autopilot-dispatch');
  await pages('autopilot-dispatch', dialog());
  await button('Close', dialog()).tap();
  await button(/^Checks, /).tap();
  await look('autopilot-checks');
  await button('Close', dialog()).tap();
  await button('Runs and changes').tap();
  await look('autopilot-runs');
  await dialog().getByRole('tab', { name: 'Changes' }).tap();
  await look('autopilot-changes');
});

test('Usage', async () => {
  await answerUsage(page);
  await page.reload();
  await go('Status');
  await button('Open Usage').tap();
  await settle(900);
  await look('usage', { sizes: ALL });
  await pages('usage', page.locator('#root'), 6);
});

test('the Vault: create, add, open, lock and recover', async () => {
  const phrase = 'correct horse battery staple walk';
  await go('Vault');
  await look('vault', { sizes: ALL });
  await button('Create vault…').tap();
  await look('vault-create', { sizes: WITH_KEYBOARD });
  await dialog().getByLabel('Passphrase', { exact: true }).fill(phrase);
  await dialog().getByLabel('Passphrase again').fill(phrase);
  await button('Continue', dialog()).tap();
  const saved = dialog().getByText('I have saved the code somewhere else');
  await expect(saved).toBeVisible({ timeout: 20_000 });
  await look('vault-code');
  await saved.tap();
  await button('Done', dialog()).tap();
  await button('Add entry').first().tap();
  await settle();
  const form = dialog();
  await form.getByLabel('Name', { exact: true }).fill('Error tracker token');
  await form.getByLabel('Value', { exact: true }).fill('not-a-real-token');
  await form.getByLabel('Only these addresses').fill('errors.example.com,');
  await look('vault-add-entry', { sizes: WITH_KEYBOARD });
  await pages('vault-add-entry', form);
  await button('Add entry', form).tap();
  await settle(600);
  await look('vault-entry');
  await button('Close', dialog()).tap();
  await settle();
  await look('vault-open', { sizes: ['phone', 'small'] });
  await button('Lock now').tap();
  await settle();
  await look('vault-locked', { sizes: WITH_KEYBOARD });
  await button('Forgot it? Use the recovery code').tap();
  await look('vault-recovery');
});

test('the Marketplace: details, consent and Add custom', async () => {
  await mockMarketplace(page);
  await page.reload();
  await go('Marketplace');
  await settle(400);
  await look('marketplace', { sizes: ALL });
  await pages('marketplace', page.locator('#root'), 2);
  await button(/Preview deploys/).first().tap();
  await look('marketplace-details');
  await button('Install', dialog('Extension details')).tap();
  await look('marketplace-consent', { sizes: WITH_KEYBOARD });
  await button('Cancel', dialog()).tap();
  await button('Install', dialog('Extension details')).tap();
  await button('Install', dialog('Install Preview deploys?')).tap();
  await ask(button('Uninstall', dialog('Extension details')), 'marketplace-uninstall');
  await button('Close', dialog('Extension details')).tap();
  await settle();
  await button('+ Add custom').tap();
  for (const tab of await dialog().getByRole('tab').all()) {
    const name = (await tab.innerText()).trim();
    await tab.tap();
    await look(slug(`marketplace custom ${name}`), { sizes: name.startsWith('From') ? WITH_KEYBOARD : ['phone'] });
  }
});

test('Settings, every section', async () => {
  await openSettings();
  await look('settings', { sizes: ALL });
  const back = button('Back to all settings');
  // Turned and back, a section is open (card c_acw1symb06).
  if (await back.isVisible()) await back.tap();
  const list = page.getByRole('navigation', { name: 'Settings' });
  const sections = await list.getByRole('button').allTextContents();
  expect(sections.length).toBeGreaterThan(15);
  for (const section of sections) {
    await button(section, list).tap();
    await settle(400);
    const name = slug(`settings ${section}`);
    await look(name);
    await pages(name, main(), 3);
    await back.tap();
    await settle(200);
  }
});

test('Settings: what it asks before something is gone', async () => {
  const { invoke } = walk;
  await walk.confirmed('settings.update', { patch: { models: { custom: [{ id: 'gateway', name: 'Company gateway', provider: 'compatible-api', baseUrl: 'https://models.storefront.example/v1', model: 'the-large-one' }] } } });
  await invoke('accounts.add', { label: 'Second account for the evening work' });
  await invoke('settings.update', { patch: { keybindings: { 'commandBar.open': ['ctrl+j'] } } });
  await invoke('settings.saveTechnique', { technique: { id: 'tech-mine', name: 'Keep it small', description: 'Asks for the smallest change.', text: 'Make the smallest change.', placement: 'first-message', builtIn: false, enabledByDefault: false, scope: 'global' } });
  await walk.confirmed('schedules.save', {
    spec: { projectId: walk.projects[SHOP]!.id, title: 'Look for updates', goal: 'Look for dependency updates in the checkout package and open one pull request for each', mode: 'auto', strategy: { kind: 'single', lead: { model: 'sonnet' } } },
    rule: { kind: 'weekdays', days: [1, 2, 3, 4, 5], time: '02:00' },
    enabled: true,
  });
  await openSettings();
  const list = page.getByRole('navigation', { name: 'Settings' });
  const section = async (name: string | RegExp, asks: () => Promise<void>) => {
    await button(name, list).tap();
    await settle(400);
    await asks();
    await button('Back to all settings').tap();
    await settle(200);
  };
  await section('Claude Code', async () => {
    await ask(button('Remove Second account for the evening work'), 'settings-remove-account');
    await page.getByRole('tab', { name: 'Models' }).tap();
    await ask(button('Remove Company gateway'), 'settings-remove-model');
  });
  await section('Keyboard shortcuts', () => ask(button('Reset all shortcuts'), 'settings-reset-shortcuts'));
  await section('Agents', () => ask(button('Delete', main()).first(), 'settings-delete-schedule', { no: 'Keep it' }));
  await section('Techniques', async () => {
    await button(/Keep it small/, main()).first().tap();
    await ask(button('Delete technique'), 'settings-delete-technique');
    const first = main().getByRole('button', { expanded: false }).first();
    await first.tap();
    await main().getByRole('textbox', { name: 'Name', exact: true }).last().fill('Mine');
    await settle(900);
    await ask(button('Reset to default'), 'settings-reset-technique');
  });
  await section(/^Artifacts/, async () => {
    const most = page.getByRole('spinbutton', { name: 'Versions kept per artifact' });
    await most.fill('10');
    await most.blur();
    await settle(450);
    await look('settings-keep-versions');
    await button('Cancel', dialog()).tap();
  });
  await section('Projects', async () => {
    await button(starting(SHOP), main()).tap();
    await settle(900);
    await look('settings-project');
    await pages('settings-project', main(), 6);
    await ask(button(/default design rules/).first(), 'settings-design-rules', { no: 'Close' });
  });
});

test("Settings: an extension's stored secret", async () => {
  await answer('extensions.settings', () => [{ key: 'deploy.token', type: 'string', secret: true, description: 'The token of the deploy service', hasValue: true }]);
  await openSettings();
  await button(/^Extensions/, page.getByRole('navigation', { name: 'Settings' })).tap();
  await settle(600);
  await ask(button('Clear deploy.token').first(), 'settings-clear-secret');
});

test('New project, the folder picker and the trust question', async () => {
  await button(/^Projects: /, main()).tap();
  await button('New project', dialog('Projects')).tap();
  const project = dialog('New project');
  for (const [tab, name] of [[/^Clone/, 'clone'], [/^New/, 'new'], [/^Open/, 'open']] as const) {
    await project.getByRole('tab', { name: tab }).tap();
    await settle(500);
    await look(`new-project-${name}`, { sizes: WITH_KEYBOARD });
  }
});

test("an extension's own screen", async () => {
  // No built-in extension has one: the browser preview's panel is called one in what the page is told.
  const undo = await answer('extensions.installed', (value: Array<{ manifest: { oide: { contributes: { panels: object[] } } } }>) => {
    const { panels } = value.find((e) => e.manifest.oide.contributes.panels.length > 0)!.manifest.oide.contributes;
    panels[0] = { ...panels[0], title: 'Deploys of every service', location: 'screen' };
    return value;
  });
  await page.reload();
  await bar('More');
  await look('more-extension');
  await button(/^Deploys of every service/, dialog('More')).tap();
  await settle(1000);
  await look('extension', { sizes: ALL });
  // Its page is a frame, which `look` does not enter.
  const frame = page.frameLocator('iframe').first().locator('body');
  expect.soft([...(await smallFields(frame)), ...(await hardToTap(frame))]).toEqual([]);
  await undo();
});

test('what oIDE shows by itself: a tip, the first question, a lost connection', async () => {
  await walk.invoke('settings.update', { patch: { ui: { tipsSeen: [] } } });
  await go('Artifacts');
  await expect(button('Got it')).toBeVisible();
  // The tip lies over what is behind it.
  await look('tip', { scope: page.locator('div').filter({ has: button('Got it') }).last() });
  const { TIP_IDS } = await import('@oide/protocol');
  await walk.invoke('settings.update', { patch: { ui: { tipsSeen: [...TIP_IDS] } } });

  const undo = await answer('telemetry.status', (value: object) => ({ ...value, showPrompt: true }));
  await page.reload();
  await expect(dialog()).toBeVisible({ timeout: 15_000 });
  await look('first-question', { sizes: ['phone', 'small', 'keyboard'] });
  await undo();
  await page.reload();
  await settle(1000);

  await page.evaluate(() => {
    const { stream } = window as unknown as { stream: EventSource };
    stream.close();
    stream.dispatchEvent(new Event('error'));
  });
  await expect(button('Reload')).toBeVisible({ timeout: 20_000 });
  await look('connection-banner');
});

test('what oIDE shows when something is missing: no agent CLI, a stopped orchestrator', async () => {
  const undo = [await answer('cli.detect', (info: object) => ({ ...info, found: false })), await answer('providers.detect', (info: object) => ({ ...info, found: false })), await answer('agents.list', () => [])];
  await page.reload();
  await expect(main().getByText(/ is not installed$/)).toBeVisible({ timeout: 15_000 });
  await look('no-cli');
  await main().getByRole('button', { name: /^Spawn agent/ }).first().tap();
  await settle();
  await look('no-cli-spawn');
  for (const end of undo) await end();

  await walk.invoke('settings.update', { patch: { orchestrator: { enabled: true, presentation: 'background' } } });
  const started = await answer('orchestrator.status', (status: object) => ({ ...status, state: 'error', stopKind: 'error', error: 'spawn claude EACCES: permission denied, open /home/me/.local/share/claude/versions/2.1.0/claude' }));
  await page.reload();
  await button(/^Orchestrator, /).tap();
  await expect(button('Start again')).toBeVisible({ timeout: 15_000 });
  await look('orchestrator-stopped', { sizes: WITH_KEYBOARD });
  await started();
  await walk.invoke('settings.update', { patch: { orchestrator: { enabled: false } } });
});

/** The tasks of the card. Each step is a tap or typed text; `task-<name>-<step>` are its pictures. */
test.describe('by touch, from start to end', () => {
  test('open a project', async () => {
    await button(/^Projects: /, main()).tap();
    await button('New project', dialog('Projects')).tap();
    await look('task-open-1');
    await button('Choose folder…', dialog('New project')).tap();
    const folders = page.getByRole('list', { name: 'Folder contents' });
    await expect(folders).toBeVisible();
    await look('task-open-2', { sizes: WITH_KEYBOARD });
    await button(MOBILE, folders).tap();
    await button('Select this folder').tap();
    await expect(button('Trust project')).toBeVisible();
    await look('task-open-3');
    await button('Trust project').tap();
    await expect.poll(async () => ((await walk.invoke('projects.list', undefined)) as Array<{ name: string }>).map((p) => p.name)).toContain(MOBILE);
    await settle(800);
    await look('task-open-4');
  });

  test('start an agent, and answer its permission and question', async () => {
    await button(/^Spawn agent/, main()).first().tap();
    const spawn = dialog('Spawn an agent');
    await spawn.getByRole('textbox').first().tap();
    await page.keyboard.type('Remember the cards people saved, and show them under the total');
    await spawn.getByLabel('Project', { exact: true }).selectOption({ label: WAREHOUSE });
    await look('task-start-1');
    await button(/^Spawn agent/, spawn).tap();
    await expect(spawn).toHaveCount(0);
    await settle(1200);
    await look('task-start-2');
    await main().getByRole('button', { name: /^Remember the cards/ }).last().tap();
    const request = page.getByRole('group', { name: 'Permission request' });
    await expect(request).toBeVisible({ timeout: 20_000 });
    await look('task-answer-1');
    await button('Allow once', request).tap();
    const question = page.getByRole('form', { name: 'Question from the agent' });
    await expect(question).toBeVisible({ timeout: 20_000 });
    await question.getByRole('radio').first().tap();
    await look('task-answer-2');
    await button('Send answer', question).tap();
    await expect(page.getByText('I put them under the total.')).toBeVisible({ timeout: 20_000 });
    await look('task-answer-3');
  });

  test('review work and merge it', async () => {
    await openReview(AGENTS.ready);
    await look('task-merge-1');
    await button(/^committed\.txt/).tap();
    await expect(page.getByText('committed by the agent').first()).toBeVisible();
    await look('task-merge-2');
    await reviewPart('Summary');
    await button('Merge into main').tap();
    await settle();
    await look('task-merge-3');
    await button(/^Merge/, dialog()).tap();
    await expect.poll(async () => (await walk.agents()).find((a) => a.title === AGENTS.ready)?.status, { timeout: 20_000 }).not.toBe('ready-for-review');
    await settle(800);
    await look('task-merge-4', { toasts: true });
  });

  test('approve a card on a board', async () => {
    await openArtifact(BOARD);
    await button(READY_CARD).first().tap();
    await look('task-card-1');
    await button('Move to Approved', dialog()).tap();
    await expect(dialog().getByText(/^Approved by you/)).toBeVisible();
    await look('task-card-2');
    await button('Close', dialog()).tap();
    await page.getByRole('tab', { name: /^Approved/ }).or(button(/^Approved/)).first().tap();
    await settle(600);
    await look('task-card-3');
  });

  test("write to an artifact's agent", async () => {
    await openArtifact(DOC);
    await page.getByRole('radio', { name: /^Agent/ }).tap();
    await page.getByRole('textbox', { name: /Message a new agent/ }).or(page.getByPlaceholder('What should change?')).first().tap();
    await page.keyboard.type('Say in one line what changed for couriers');
    await look('task-artifact-1');
    await button('Start the agent').tap();
    await expect(page.getByText('Noted. Shall I look at the pages in the archive too?')).toBeVisible({ timeout: 20_000 });
    await look('task-artifact-2', { sizes: WITH_KEYBOARD });
  });

  test('change a setting', async () => {
    await openSettings();
    await button('Agents', page.getByRole('navigation', { name: 'Settings' })).tap();
    const most = page.getByRole('spinbutton', { name: /Max/ }).first();
    await most.tap();
    await most.fill('5');
    await most.blur();
    await expect.poll(async () => ((await walk.invoke('settings.get', undefined)) as { agents: { maxRunning: number } }).agents.maxRunning).toBe(5);
    await look('task-setting', { toasts: true });
  });

  test('talk to the orchestrator, stop its answer, a countdown and a drive', async () => {
    const orb = button(/^Orchestrator, /);
    const panel = dialog('Orchestrator');
    const field = panel.getByRole('textbox', { name: 'Message the orchestrator' });
    const open = async () => {
      if (!(await panel.isVisible())) await orb.tap();
      await expect(panel).toBeVisible();
    };
    const ready = () => expect(button('Orchestrator, ready')).toBeVisible({ timeout: 60_000 });
    const settings = (patch: Record<string, unknown>) => walk.invoke('settings.update', { patch: { orchestrator: patch } });
    /** The fake CLI makes the tool calls its lines name. */
    const ask = async (text: string, ...calls: string[]) => {
      await open();
      await field.tap();
      await field.fill([text, ...calls].join('\n'));
      await button('Send', panel).tap();
    };
    await open();
    await look('orchestrator-off', { sizes: WITH_KEYBOARD, scope: panel });
    // Not what the task is about: a countdown long enough for its pictures, a drive slow enough to stop, no voice.
    await settings({ presentation: 'background', confirmSeconds: 15, driveSpeed: 'slow', speakReplies: false, tapSend: 'press' });
    // It is off: the first message turns it on.
    await ask('Which projects are open? [fake-scenario:oide-invoke]', 'fake-invoke: {"command":"projects.list"}');
    await expect(panel.getByText('Done. projects.list: ok')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('status', { name: 'Orchestrator turned on' })).toBeVisible();
    await look('task-orchestrator-turned-on', { scope: panel });
    await ready();
    await look('orchestrator', { sizes: ALL, scope: panel });
    await ask('Run the tests. [fake-scenario:research-question]');
    await expect(panel.getByRole('form', { name: 'Question from the agent' })).toBeVisible({ timeout: 60_000 });
    await look('orchestrator-question', { sizes: WITH_KEYBOARD, scope: panel });
    await button('Stop', panel).tap();
    await ready();
    await look('task-orchestrator-stopped', { scope: panel });

    const boardId = walk.artifacts[BOARD]!;
    const read = async () => {
      const { meta, content } = (await walk.invoke('artifacts.get', { id: boardId })) as { meta: { version: number }; content: string };
      return { version: meta.version, cards: (JSON.parse(content) as { cards: Array<{ id: string; title: string; column: string }> }).cards };
    };
    const board = await read();
    const asked = board.cards.find((c) => /^Round/.test(c.title))!;
    await ask('Approve it. [fake-scenario:oide-invoke]', `fake-cards-approve: ${JSON.stringify({ boardId, cardIds: [asked.id], version: board.version })}`);
    const countdown = page.getByRole('group', { name: /^Confirm: / });
    await expect(countdown).toBeVisible({ timeout: 60_000 });
    const offer = dialog('Download the voice model');
    await expect(offer).toBeVisible();
    // The countdown lies over the chat: only what is on it has to be free.
    await look('orchestrator-countdown', { sizes: WITH_KEYBOARD, scope: countdown });
    await button('Not now', offer).tap();
    await button('Cancel', countdown).tap();
    await expect(countdown).toBeHidden();
    await ready();
    expect((await read()).cards.find((c) => c.id === asked.id)!.column).toBe(asked.column);

    await fromServer('orchestrator.event', {
      kind: 'plans',
      plans: {
        activeId: 'plan-e2e',
        plans: [{ id: 'plan-e2e', title: 'Ship the spring launch of the storefront', goal: 'Ship it', steps: [{ name: 'Look at the board', state: 'done' }, { name: 'Make a design for the pricing page', state: 'doing' }, { name: 'Approve the cards', state: 'todo' }], current: 1, revision: 1, changed: [], artifacts: [], createdAt: 1, updatedAt: 1 }],
      },
    });
    await field.tap();
    await look('orchestrator-plan', { sizes: WITH_KEYBOARD, scope: panel });
    await button('Plan actions', panel).tap();
    await look('orchestrator-plan-menu');
    await tapBeside(menu());

    await settings({ presentation: 'drive' });
    const moved = board.cards.filter((c) => c.title !== READY_CARD && c.id !== asked.id).slice(0, 6);
    await ask('Move the cards. [fake-scenario:oide-invoke]', ...moved.map((c) => `fake-invoke: ${JSON.stringify({ command: 'artifacts.boardApply', input: { id: boardId, ops: [{ op: 'move_card', cardId: c.id, column: 'Approved' }] } })}`));
    const banner = page.getByTestId('drive-banner');
    await expect(banner).toBeVisible({ timeout: 60_000 });
    await look('task-orchestrator-drive', { scope: banner });
    await button('Stop', banner).tap();
    await expect(banner).toBeHidden({ timeout: 30_000 });
    await ready();
    const last = moved.at(-1)!;
    expect((await read()).cards.find((c) => c.id === last.id)!.column).toBe(last.column);
    await look('task-orchestrator-drive-stopped');

    await page.reload();
    await ready();
    await button('Talk to the orchestrator', page.locator('header.h-header')).tap();
    const voice = page.getByRole('status', { name: 'Voice', exact: true }).locator('..');
    await expect(voice).toContainText('List the projects.', { timeout: 20_000 });
    await look('orchestrator-voice', { sizes: WITH_KEYBOARD, scope: voice });
    await button('Cancel', voice).tap();
  });
});
