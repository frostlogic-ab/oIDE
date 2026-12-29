import { rm } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The orchestrator in web mode (wiki web-mode.md, orchestrator.md › Web mode), in a real browser on the built web
 * server: switched on in Settings, asked by typing in its panel (the fake CLI's `oide-invoke` scenario), switched on again
 * by a typed message, a waiting message given back by Stop, a countdown cancelled and one that runs out, a change that asks in its own dialog instead,
 * a drive that moves the tab and one the person's click pauses, and its conversation after the server restarts.
 * `window.oide.invoke` only sets up the board and the settings, and reads what a request changed.
 */

let ctx: LaunchedWebApp;
let repo: string;
let boardId: string;
const cards: Record<string, string> = {};

const KEPT = 'Rewrite the README';
const APPROVED = 'Fix login';
const DRIVEN = 'Fix the header';
/** Moved one after the other, so the click lands while the drive still has cards to move. */
const QUEUED = ['First move', 'Second move', 'Last move'];
const HELLO = 'Which projects are open?';

const invoke = (command: string, input?: unknown) => invoker(ctx.page)(command, input);

const panel = () => ctx.page.getByRole('dialog', { name: 'Orchestrator' });
const banner = () => ctx.page.getByTestId('drive-banner');
const screen = (name: 'wall' | 'artifacts') => ctx.page.locator(`[data-screen="${name}"]`);
const pillFor = (title: string) => ctx.page.getByRole('group', { name: `Confirm: Approve "${title}" for work` });

/** The panel's transcript; the panel is opened from the top bar when it is closed. */
async function transcript() {
  if (!(await panel().isVisible())) await ctx.page.getByRole('button', { name: /^Orchestrator, / }).click();
  return panel().getByRole('list', { name: 'Orchestrator transcript' });
}

/** The person types a request in the panel and presses Enter; the fake CLI makes the tool calls its lines name. */
async function ask(text: string, ...calls: string[]) {
  await transcript();
  const box = panel().getByRole('textbox', { name: 'Message the orchestrator' });
  await box.fill([`${text} [fake-scenario:oide-invoke]`, ...calls].join('\n'));
  await box.press('Enter');
  await expect(box).toHaveValue('');
}

const moveTo = (title: string, column: string) =>
  `fake-invoke: ${JSON.stringify({ command: 'artifacts.boardApply', input: { id: boardId, ops: [{ op: 'move_card', cardId: cards[title], column }] } })}`;

type Got = { content: string; meta: { version: number } };
const readBoard = async () => (await invoke('artifacts.get', { id: boardId })) as Got;

async function approveCall(title: string) {
  return `fake-cards-approve: ${JSON.stringify({ boardId, cardIds: [cards[title]], version: (await readBoard()).meta.version })}`;
}

/** The column a card is in, by name. */
async function columnOf(title: string): Promise<string | undefined> {
  const board = JSON.parse((await readBoard()).content) as { columns: Array<{ id: string; name: string }>; cards: Array<{ id: string; column: string }> };
  return board.columns.find((c) => c.id === board.cards.find((k) => k.id === cards[title])?.column)?.name;
}

const goToWall = async () => {
  await primaryNav(ctx.page).getByRole('button', { name: 'Agents', exact: true }).click();
  await expect(screen('wall')).toBeVisible();
};

const orchestratorSettings = (patch: Record<string, unknown>) => invoke('settings.update', { patch: { orchestrator: patch } });

// One server and one conversation for the whole file: a retry runs all of it again on a fresh profile.
test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-web-repo-');
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo });
  // The orchestrator works on this project: opened through the server's own folder picker and trust question.
  const opened = invoke('projects.open', {});
  await ctx.page.getByRole('button', { name: 'Select this folder' }).click();
  await ctx.page.getByRole('button', { name: 'Trust project' }).click();
  expect(await opened).toMatchObject({ trusted: true });
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('switched on in Settings, it answers a request typed in its panel', async () => {
  const { page } = ctx;
  await primaryNav(page).getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Orchestrator' }).click();
  const toggle = page.getByRole('switch', { name: 'Orchestrator', exact: true });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(page.getByRole('button', { name: 'Orchestrator, ready' })).toBeVisible({ timeout: 60_000 });

  await ask(HELLO, 'fake-invoke: {"command":"projects.list"}');
  const lines = await transcript();
  await expect(lines.getByText(HELLO)).toBeVisible();
  await expect(lines.getByText('Done. projects.list: ok')).toBeVisible({ timeout: 60_000 });
});

test('switched off it stops, and a typed message turns its switch on again and says so', async () => {
  const { page } = ctx;
  const toggle = page.getByRole('switch', { name: 'Orchestrator', exact: true });
  await panel().getByRole('button', { name: 'Close the orchestrator panel' }).click();
  await expect(page.getByText(/its button is in the top bar/)).toBeHidden();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByText(/its button is in the top bar/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Orchestrator, off' })).toBeVisible({ timeout: 30_000 });

  await ask('Are you there?', 'fake-invoke: {"command":"app.info"}');
  const line = panel().getByRole('status', { name: 'Orchestrator turned on' });
  await expect(line).toHaveText('The orchestrator is on. Turn it off in Settings.', { timeout: 60_000 });
  await expect(toggle).toBeChecked();
  await expect((await transcript()).getByText('Done. app.info: ok')).toBeVisible({ timeout: 60_000 });
  await line.getByRole('button', { name: 'Settings' }).click();
  await expect(panel()).toBeHidden();
  await transcript();
  await expect(line).toBeHidden();
});

test('Stop gives a waiting message back to the tab it was typed in, also when pressed in another tab', async () => {
  const { page } = ctx;
  const box = panel().getByRole('textbox', { name: 'Message the orchestrator' });
  await transcript();
  // It asks a question, so its turn runs until it is answered or stopped.
  await box.fill('Run the tests. [fake-scenario:research-question]');
  await box.press('Enter');
  await expect(page.getByRole('button', { name: 'Orchestrator, waiting for your confirmation' })).toBeVisible({ timeout: 60_000 });
  await box.fill('Only the unit tests.');
  await box.press('Enter');
  await expect(panel().getByText('waiting: read when the current step ends')).toBeVisible();
  await box.fill('And the lint.');

  const other = await page.context().newPage();
  await other.goto(page.url());
  await other.getByRole('button', { name: /^Orchestrator, / }).click();
  const otherPanel = other.getByRole('dialog', { name: 'Orchestrator' });
  await otherPanel.getByRole('button', { name: 'Stop', exact: true }).click();

  await expect(box).toHaveValue('Only the unit tests.\n\nAnd the lint.');
  await expect(panel().getByText('waiting: read when the current step ends')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Orchestrator, ready' })).toBeVisible({ timeout: 30_000 });
  await expect(otherPanel.getByRole('textbox', { name: 'Message the orchestrator' })).toHaveValue('');
  // Nothing was sent by itself.
  await expect((await transcript()).getByText('Only the unit tests.')).toBeHidden();
  await other.close();
  await box.fill('');
});

test('Cancel on the countdown: the card is not approved', async () => {
  const board = (await invoke('artifacts.create', { title: 'Web board', kind: 'board', location: 'app-data' })) as { id: string };
  boardId = board.id;
  const titles = [KEPT, APPROVED, DRIVEN, ...QUEUED];
  const added = (await invoke('artifacts.boardApply', { id: boardId, ops: titles.map((title) => ({ op: 'add_card', title, column: 'Proposed' })) })) as { results: Array<{ cardId?: string }> };
  titles.forEach((title, i) => (cards[title] = added.results[i]!.cardId!));

  // Long enough to press Cancel on a slow machine.
  await orchestratorSettings({ presentation: 'background', confirmSeconds: 15 });
  await ask(`Approve ${KEPT}.`, await approveCall(KEPT));
  const pill = pillFor(KEPT);
  await expect(pill).toBeVisible({ timeout: 60_000 });
  await pill.getByRole('button', { name: 'Cancel' }).click();
  await expect(pill).toBeHidden();
  await expect((await transcript()).getByText('cards_approve: cancelled')).toBeVisible({ timeout: 30_000 });
  expect(await columnOf(KEPT)).toBe('Proposed');
});

test('a countdown that runs out approves the card', async () => {
  await orchestratorSettings({ confirmSeconds: 3 });
  await ask(`Approve ${APPROVED}.`, await approveCall(APPROVED));
  const pill = pillFor(APPROVED);
  await expect(pill).toBeVisible({ timeout: 60_000 });
  // Nobody answers it.
  await expect(pill).toBeHidden({ timeout: 30_000 });
  await expect((await transcript()).getByText('cards_approve: approved')).toBeVisible({ timeout: 30_000 });
  expect(await columnOf(APPROVED)).toBe('Approved');
  const approvals = (await invoke('artifacts.boardApprovals', { id: boardId })) as { cards: Record<string, { state: string }> };
  expect(approvals.cards[cards[APPROVED]!]?.state).toBe('approved');
  expect(await columnOf(KEPT)).toBe('Proposed');
});

test("a change that opens oIDE's own dialog asks there only, and Cancel in it is a refusal", async () => {
  const { page } = ctx;
  await orchestratorSettings({ presentation: 'background', confirmSeconds: 15 });
  const flags = async () => ((await invoke('settings.get')) as { claude: { extraFlags: string } }).claude.extraFlags;
  const before = await flags();
  const call = `fake-invoke: ${JSON.stringify({ command: 'settings.update', input: { patch: { claude: { extraFlags: '--verbose' } } } })}`;
  const dialog = page.getByRole('dialog', { name: 'Pass these flags to every agent?' });
  const waits = panel().getByText('Waiting for your answer in the dialog');
  const pills = page.getByRole('group', { name: /^Confirm: / });

  await ask('Add the verbose flag.', call);
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  await expect(waits).toBeVisible();
  await expect(pills).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(waits).toBeHidden();
  await expect((await transcript()).getByText(/Done\. settings\.update: .*did not say yes in oIDE's dialog/)).toBeVisible({ timeout: 30_000 });
  expect(await flags()).toBe(before);

  await ask('Add it after all.', call);
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  await expect(pills).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Use these flags' }).click();
  await expect((await transcript()).getByText('Done. settings.update: ok')).toBeVisible({ timeout: 30_000 });
  await expect(pills).toHaveCount(0);
  expect(await flags()).toBe('--verbose');

  // Emptying them opens no dialog, so the countdown asks.
  await ask('Take the flag away.', call.replace('--verbose', ''));
  await expect(pills).toHaveCount(1, { timeout: 60_000 });
  await expect(dialog).toBeHidden();
  expect(await flags()).toBe('--verbose');
  await pills.getByRole('button', { name: 'Cancel' }).click();
  await expect(pills).toHaveCount(0);
  await invoke('settings.update', { patch: { claude: { extraFlags: before } } });
});

test('drive mode moves the tab to the board, and the moved card pulses', async () => {
  await orchestratorSettings({ presentation: 'drive', driveSpeed: 'slow' });
  await goToWall();
  await ask(`Move ${DRIVEN} to Approved.`, moveTo(DRIVEN, 'Approved'));
  await expect(screen('artifacts')).toBeVisible({ timeout: 60_000 });
  await expect(banner()).toContainText('The orchestrator is driving');
  await expect(ctx.page.locator(`[data-card-id="${cards[DRIVEN]}"]`)).toHaveAttribute('data-drive-pulse', '', { timeout: 15_000 });
  expect(await columnOf(DRIVEN)).toBe('Approved');
  // The turn ends: the banner goes, and the tab stays on the board.
  await expect(banner()).toBeHidden({ timeout: 30_000 });
  await expect(screen('artifacts')).toBeVisible();
});

test("the person's click takes the window: it stays put, and the cards still to move are moved in the background", async () => {
  await goToWall();
  await ask('Move three cards to Approved.', ...QUEUED.map((title) => moveTo(title, 'Approved')));
  await expect(screen('artifacts')).toBeVisible({ timeout: 60_000 });
  await expect(banner()).toContainText('The orchestrator is driving');
  await ctx.page.getByRole('list', { name: 'Proposed cards' }).click({ position: { x: 2, y: 2 } });
  await expect(banner()).toContainText('You have the window. It goes on in the background.');
  await expect(banner().getByRole('button', { name: 'Show me again' })).toBeVisible();
  // They go where they like, and the window stays there.
  await goToWall();
  await expect((await transcript()).getByText('Done. artifacts.boardApply: ok | artifacts.boardApply: ok | artifacts.boardApply: ok')).toBeVisible({ timeout: 30_000 });
  for (const title of QUEUED) expect(await columnOf(title)).toBe('Approved');
  await expect(screen('wall')).toBeVisible();
  await expect(banner()).toBeHidden({ timeout: 30_000 });
});

test('after a restart of the server on the same profile, its conversation is there and goes on', async () => {
  await ctx.restart();
  // It starts with the server: the typed message above turned the setting on.
  await expect(ctx.page.getByRole('button', { name: 'Orchestrator, ready' })).toBeVisible({ timeout: 60_000 });
  const lines = await transcript();
  await expect(lines.getByText(HELLO)).toBeVisible();
  await expect(lines.getByText('Done. projects.list: ok')).toBeVisible();
  await expect(lines.getByText('cards_approve: approved')).toBeVisible();

  await ask('And the version?', 'fake-invoke: {"command":"app.info"}');
  await expect(lines.getByText('Done. app.info: ok')).toBeVisible({ timeout: 60_000 });
});

test('no console errors', () => {
  expect(ctx.consoleErrors).toEqual([]);
});
