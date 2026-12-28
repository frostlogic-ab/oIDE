import { rm } from 'node:fs/promises';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { AutopilotStatus, BoardOp, IssueSyncStatus, KanbanBoard, LocalLandingStatus } from '@oide/protocol';
import { invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The top of a kanban board on a phone (wiki kanban-boards.md › The header on a phone), by tapping only on the built web
 * server: the header with its search and More, the status rows, Columns and properties, Plan with an agent and Approve
 * cards. The board, its cards and the planning agent (on the fake CLI) are real; what Autopilot, landing and the issue
 * sync say is this file's (`answers`), so that both hold at once.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
const AREA = 'board-header';
const BOARD = 'Everything the storefront needs before the spring launch';
const LINE = 'Holding: 3 agents wait for you';

let ctx: LaunchedWebApp;
let page: Page;
let repo: string;
let boardId: string;
let projectId: string;
/** What the server is made to say; a command that is not here gets its own answer. */
const answers = new Map<string, unknown>();

test.describe.configure({ mode: 'serial', timeout: 60_000 });

const invoke = (command: string, input?: unknown) => invoker(page)(command, input);
const saved = async () => JSON.parse(((await invoke('artifacts.get', { id: boardId })) as { content: string }).content) as KanbanBoard;
const view = () => page.getByRole('region', { name: `${BOARD} (open)` });
const row = () => page.getByTestId('artifact-header-row');
const strip = () => page.getByRole('group', { name: 'Board status' });
const more = () => row().getByRole('button', { name: `More actions for ${BOARD}` });
const item = (name: string) => page.getByRole('menu').getByRole('menuitem', { name, exact: true });
const dialog = (name: string) => page.getByRole('dialog', { name, exact: true });

async function openBoard(): Promise<void> {
  await primaryNav(page).getByRole('button', { name: 'Artifacts' }).tap();
  if (!(await view().isVisible())) await page.getByRole('tabpanel', { name: 'Artifacts' }).locator('button[aria-pressed]').filter({ hasText: BOARD }).tap();
  await expect(view()).toBeVisible();
}

/** Its text is all there: no ellipsis, nothing cut off. */
async function expectInFull(text: Locator): Promise<void> {
  await expect(text).toBeInViewport({ ratio: 0.99 });
  expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1 && getComputedStyle(el).whiteSpace !== 'nowrap')).toBe(true);
}

/** At both sizes: `check`, then a picture. */
async function shots(name: string, check: () => Promise<void>, height?: number): Promise<void> {
  for (const size of [SMALL_PHONE, PHONE]) {
    await page.setViewportSize({ ...size, ...(height ? { height } : {}) });
    await expect(check).toPass({ timeout: 10_000 });
    await phoneShot(page, AREA, name);
  }
}

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-phone-board-header-');
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo }, { phone: true });
  page = ctx.page;
  page.setDefaultTimeout(10_000);
  await page.route('**/_oide/invoke', async (route) => {
    const { command } = route.request().postDataJSON() as { command: string };
    return answers.has(command) ? route.fulfill({ json: { ok: true, value: answers.get(command) } }) : route.fallback();
  });
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  projectId = ((await opened) as { id: string }).id;
  boardId = ((await invoke('artifacts.create', { title: BOARD, kind: 'board', projectId, location: 'app-data' })) as { id: string }).id;
  const ops: BoardOp[] = [
    { op: 'add_card', title: 'Export the usage table', column: 'Proposed', props: { Priority: 'P1' } },
    { op: 'add_card', title: 'Show the last sync time', column: 'Proposed' },
    { op: 'add_card', title: 'Sort by column', column: 'Shipped' },
  ];
  await invoke('artifacts.boardApply', { id: boardId, ops });
  await openBoard();
});

test.afterAll(async () => {
  await ctx?.close();
  if (repo) await rm(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

test.beforeEach(() => page.setViewportSize(PHONE));

test('the header has Back, the title, search and More, which has the rest', async () => {
  await shots('header', async () => {
    await expect(row().getByRole('button')).toHaveCount(3);
    expect((await row().getByRole('heading', { name: BOARD }).boundingBox())!.width).toBeGreaterThan(150);
    await expectInReach(view());
  });
  for (const b of await row().getByRole('button').all()) await expectFingerSize(b);
  await more().tap();
  await shots('more', async () => {
    await expect(page.getByRole('menu').getByRole('menuitem')).toHaveCount(9);
    await expectInReach(page.getByRole('menu'));
  });
  await item('Research…').tap();
  await page.getByRole('dialog', { name: /^Research/ }).getByRole('button', { name: 'Close', exact: true }).tap();
  for (const [name, opens] of [['Columns and properties', 'Columns and properties'], ['Sources (GitHub issues)', 'Columns and properties'], ['Plan with an agent…', 'Plan with an agent']] as const) {
    await more().tap();
    await item(name).tap();
    await dialog(opens).getByRole('button', { name: /^(Done|Cancel)$/ }).tap();
    await expect(dialog(opens)).toHaveCount(0);
  }
  await more().tap();
  await item('Autopilot readiness').tap();
  await dialog('Autopilot readiness').getByRole('button', { name: 'Close', exact: true }).tap();
  await more().tap();
  await item('New card').tap();
  await expect(dialog('Card').getByRole('textbox', { name: 'Title' })).toHaveValue('Untitled');
  await dialog('Card').getByRole('button', { name: 'Close', exact: true }).tap();
});

test('search opens a field over the whole row, with the matches in view above the keyboard; Close and Back end it', async () => {
  const field = row().getByRole('searchbox', { name: 'Search cards' });
  await row().getByRole('button', { name: 'Search cards' }).tap();
  await expect(field).toBeFocused();
  await field.fill('usage');
  await shots(
    'search',
    async () => {
      expect((await field.boundingBox())!.width).toBeGreaterThan(page.viewportSize()!.width * 0.65);
      await expect(page.getByRole('button', { name: 'Export the usage table', exact: true })).toBeInViewport({ ratio: 0.99 });
      await expect(page.getByRole('button', { name: 'Show the last sync time', exact: true })).toHaveCount(0);
      await expectInReach(row());
    },
    420,
  );
  await expectFieldText(row());
  await page.setViewportSize(PHONE);
  await row().getByRole('button', { name: 'Close search' }).tap();
  await expect(field).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show the last sync time', exact: true })).toBeVisible();
  // An empty one closes too.
  await row().getByRole('button', { name: 'Search cards' }).tap();
  await row().getByRole('button', { name: 'Close search' }).tap();
  await expect(field).toHaveCount(0);
  await row().getByRole('button', { name: 'Search cards' }).tap();
  await field.fill('usage');
  await page.goBack();
  await expect(field).toHaveCount(0);
  await expect(view()).toBeVisible();
  await expect(strip()).toBeVisible();
});

test('Autopilot and landing hold at once: both reasons in full, and both fixes work', async () => {
  const autopilot: AutopilotStatus = {
    paused: false,
    boards: [
      {
        boardId, projectId, title: BOARD, enabled: true, next: (await saved()).cards[0]!.id, holding: 'review_wip', eligible: 1, waiting: 0, unapproved: 0, running: 0, startsToday: 2,
        waitingForYou: { count: 3, limit: 3, agents: [{ id: 'a1', wait: 'review' }, { id: 'a2', wait: 'question' }, { id: 'a3', wait: 'checks_missing' }] },
      },
    ],
  };
  const landing: LocalLandingStatus = {
    paused: false,
    projects: [{ projectId, push: false, queued: Array.from({ length: 27 }, (_, i) => `q${i}`), holding: 'no_checks', holdingSince: 1 }],
  };
  const issues: IssueSyncStatus = {
    boardId, sources: 1, issues: 12, changedCards: [], importedCards: [], syncing: false,
    last: { at: Date.now() - 180_000, outcome: 'error', error: 'gh could not reach github.com', added: 0, changed: 0, closed: 0, open: 0 },
  };
  answers.set('autopilot.status', autopilot);
  answers.set('landing.status', landing);
  answers.set('issues.status', issues);
  await page.reload();
  await openBoard();
  const line = page.getByTestId('autopilot-line');
  const hold = page.getByTestId('landing-hold-line');
  await shots('holds', async () => {
    await expect(line).toContainText(LINE);
    await expect(hold).toHaveText('Landing holds: the project has no accepted checks: oIDE merges only after they pass · 27 waiting');
    await expectInFull(line);
    await expectInFull(hold);
    await expectInFull(strip().getByText(/gh could not reach github\.com/));
    await expectInReach(view());
    // The board keeps a good part of the screen.
    expect((await view().getByRole('main').boundingBox())!.height).toBeGreaterThan(250);
  });
  for (const b of await strip().getByRole('button').all()) await expectFingerSize(b);

  await strip().getByRole('button', { name: 'Show them' }).tap();
  const list = dialog('Agents that wait for you');
  await shots('waiting-agents', async () => {
    await expect(list.getByRole('listitem')).toHaveCount(3);
    await expectInReach(list);
  });
  await list.getByRole('button', { name: 'Close' }).tap();

  await strip().getByRole('button', { name: 'Change the limit' }).tap();
  await expect(page.locator('[data-screen="settings"]')).toBeVisible();
  await openBoard();
  await strip().getByRole('button', { name: 'Review and accept checks' }).tap();
  await expect(page.locator('[data-screen="settings"]')).toBeVisible();
  answers.clear();
  await page.reload();
  await openBoard();
});

test('a column is renamed, given a role and moved, and a property and its options are edited', async () => {
  await more().tap();
  await item('Columns and properties').tap();
  const settings = dialog('Columns and properties');
  const done = settings.getByRole('button', { name: 'Done' });
  const name = settings.getByRole('textbox', { name: 'Name of property Priority' });
  await shots('settings-properties', async () => {
    expect((await name.boundingBox())!.width).toBeGreaterThan(page.viewportSize()!.width * 0.7);
    // Wide enough to read what is picked.
    expect((await settings.getByRole('combobox', { name: 'Type of Priority' }).boundingBox())!.width).toBeGreaterThan(110);
    await expect(settings.getByRole('tab', { name: 'Columns' })).toBeInViewport({ ratio: 0.99 });
    await expectInReach(settings);
    await expectFieldText(settings);
  });
  for (const c of await settings.locator('button:visible, input:visible, select:visible').all()) await expectFingerSize(c);
  await name.fill('Urgency');
  await settings.getByRole('textbox', { name: 'Name of option P1' }).fill('Soon');
  // The next field takes the focus, which saves the name.
  await settings.getByRole('textbox', { name: 'Name of option P2' }).tap();
  await settings.getByRole('combobox', { name: 'Colour of Soon' }).selectOption('green');
  await settings.getByRole('button', { name: 'Move Urgency down' }).tap();
  await expect.poll(async () => (await saved()).properties.findIndex((p) => p.name === 'Urgency')).toBe(1);
  await expect.poll(async () => (await saved()).properties[1]!.options!.find((o) => o.name === 'Soon')?.color).toBe('green');

  await settings.getByRole('tab', { name: 'Columns' }).tap();
  await shots('settings-columns', async () => {
    expect((await settings.getByRole('textbox', { name: 'Name of column Proposed' }).boundingBox())!.width).toBeGreaterThan(page.viewportSize()!.width * 0.7);
    await expectInReach(settings);
  });
  for (const c of await settings.locator('button:visible, input:visible, select:visible').all()) await expectFingerSize(c);
  await settings.getByRole('combobox', { name: 'Role of Shipped' }).selectOption({ label: 'No role' });
  await settings.getByRole('button', { name: "Move Won't do left" }).tap();
  await expect.poll(async () => (await saved()).columns.map((c) => c.name).slice(-2)).toEqual(["Won't do", 'Shipped']);
  // Done saves the name still being typed.
  await settings.getByRole('textbox', { name: 'Name of column Proposed' }).fill('Ideas');
  await done.tap();
  await expect(settings).toHaveCount(0);
  await expect.poll(async () => (await saved()).columns[0]!.name).toBe('Ideas');
  const b = await saved();
  expect(b.roles?.done ?? []).not.toContain(b.columns.find((c) => c.name === 'Shipped')!.id);

  await more().tap();
  await item('Sources (GitHub issues)').tap();
  await shots('settings-sources', () => expectInReach(settings));
  await done.tap();
});

test('cards are approved from their list', async () => {
  // Not moved by a person who saw them, so they wait for an approval.
  const { cards } = await saved();
  await invoke('artifacts.boardApply', { id: boardId, ops: cards.slice(0, 2).map((c) => ({ op: 'move_card', cardId: c.id, column: 'Approved' })) });
  answers.set('autopilot.status', { paused: false, boards: [{ boardId, projectId, enabled: true, holding: 'nothing_eligible', eligible: 0, waiting: 2, unapproved: 2, running: 0, startsToday: 0 }] } satisfies AutopilotStatus);
  await page.reload();
  await openBoard();
  await strip().getByRole('button', { name: 'Approve 2 cards…' }).tap();
  const list = dialog('Approve cards');
  await list.getByRole('checkbox', { name: 'Select all' }).check();
  await shots('approve', async () => {
    await expect(list.getByRole('button', { name: 'Approve 2 cards', exact: true })).toBeInViewport({ ratio: 0.99 });
    await expectInReach(list);
  });
  await list.getByRole('button', { name: 'Approve 2 cards', exact: true }).tap();
  await expect(list).toHaveCount(0);
  const { cards: approved } = (await invoke('artifacts.boardApprovals', { id: boardId })) as { cards: Record<string, { state: string }> };
  expect(Object.values(approved).map((a) => a.state)).toEqual(['approved', 'approved']);
  answers.clear();
});

test('a goal is written and the plan started with the keyboard open', async () => {
  await more().tap();
  await item('Plan with an agent…').tap();
  const plan = dialog('Plan with an agent');
  await shots('plan', async () => {
    await expectInReach(plan);
    await expectFieldText(plan);
  });
  const goal = plan.getByRole('textbox', { name: 'Goal' });
  const start = plan.getByRole('button', { name: 'Start planning' });
  await goal.tap();
  await goal.fill('Let people download the numbers of the usage screen as a file they can open in a spreadsheet.');
  await shots(
    'plan-keyboard',
    async () => {
      await expect(goal).toBeInViewport({ ratio: 0.99 });
      await expect(start).toBeInViewport({ ratio: 0.99 });
    },
    420,
  );
  await start.tap();
  await expect(plan).toHaveCount(0);
  await expect.poll(async () => ((await invoke('agents.list')) as Array<{ title: string }>).some((a) => /^Plan/.test(a.title))).toBe(true);
});
