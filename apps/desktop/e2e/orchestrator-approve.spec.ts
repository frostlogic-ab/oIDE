import { rm } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { LaunchedApp } from './app';
import { invoker, launchLineApp, makeLineRepo, primaryNav, setupLineBoard, type Agent } from './autopilot-setup';

/**
 * "Approve the login card", end to end in the built app (wiki orchestrator.md › Approving cards): the person asks the
 * orchestrator (the fake CLI's `oide-invoke` scenario, `fake-cards-approve:` lines), the pill names the card, and
 * - Cancel leaves the card in Proposed, with no agent;
 * - a countdown that runs out approves it, and Autopilot, on for the board, starts an agent for it.
 * In drive mode the window goes from the Wall to the board first, and the approved card pulses.
 */

const KEPT = 'Rewrite the README';
const APPROVED = 'Fix login';

let ctx: LaunchedApp;
let repo: string;
let boardId: string;
let keptId: string;
let approvedId: string;

type Got = { content: string; meta: { version: number } };

const invoke = (command: string, input?: unknown) => invoker(ctx.page)(command, input);

/** The column a card is in, by name. */
async function columnOf(cardId: string): Promise<string | undefined> {
  const board = JSON.parse(((await invoke('artifacts.get', { id: boardId })) as Got).content) as { columns: Array<{ id: string; name: string }>; cards: Array<{ id: string; column: string }> };
  return board.columns.find((c) => c.id === board.cards.find((k) => k.id === cardId)?.column)?.name;
}

const agentsOf = async (cardId: string) => ((await invoke('agents.list')) as Agent[]).filter((a) => a.autopilot?.cardId === cardId);

/** The person, on the Wall, asks for one card to be approved as the board reads now. */
async function askFromTheWall(title: string, cardId: string) {
  await primaryNav(ctx.page).getByRole('button', { name: 'Agents', exact: true }).click();
  await expect(ctx.page.locator('[data-screen="wall"]')).toBeVisible();
  const { version } = ((await invoke('artifacts.get', { id: boardId })) as Got).meta;
  const input = { boardId, cardIds: [cardId], version };
  await invoke('orchestrator.send', { text: `Approve ${title}. [fake-scenario:oide-invoke]\nfake-cards-approve: ${JSON.stringify(input)}`, source: 'text' });
}

const pillFor = (title: string) => ctx.page.getByRole('group', { name: `Confirm: Approve "${title}" for work` });

/** The orchestrator panel's transcript, opened from the top bar when it is closed. */
async function transcript() {
  const panel = ctx.page.getByRole('dialog', { name: 'Orchestrator' });
  if (!(await panel.isVisible())) await ctx.page.getByRole('button', { name: /^Orchestrator, / }).click();
  return panel.getByRole('list', { name: 'Orchestrator transcript' });
}

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-orch-approve-');
  ctx = await launchLineApp(repo);
  ({ boardId } = await setupLineBoard(invoke, repo));
  const added = (await invoke('artifacts.boardApply', {
    id: boardId,
    ops: [
      { op: 'add_card', title: KEPT, column: 'Proposed', body: 'Not yet. [fake-scenario:review]' },
      { op: 'add_card', title: APPROVED, column: 'Proposed', body: 'Add feature.txt. [fake-scenario:review]' },
    ],
  })) as { approved?: string[]; results: Array<{ cardId?: string }> };
  expect(added.approved ?? []).toEqual([]);
  [keptId, approvedId] = added.results.map((r) => r.cardId!) as [string, string];
  const autopilot = (await invoke('autopilot.setEnabled', { boardId, enabled: true })) as { boards: Array<{ boardId: string; enabled: boolean }> };
  expect(autopilot.boards.find((b) => b.boardId === boardId)?.enabled).toBe(true);
  // Slow enough to watch, and the shortest countdown: one test lets it run out.
  await invoke('settings.update', { patch: { orchestrator: { enabled: true, presentation: 'drive', driveSpeed: 'slow', confirmSeconds: 3 } } });
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('Cancel on the pill: the card stays in Proposed, and Autopilot starts nothing', async () => {
  test.setTimeout(120_000);
  // Long enough to press Cancel on a slow machine.
  await invoke('settings.update', { patch: { orchestrator: { confirmSeconds: 15 } } });
  await askFromTheWall(KEPT, keptId);
  const pill = pillFor(KEPT);
  await expect(pill).toBeVisible({ timeout: 60_000 });
  await pill.getByRole('button', { name: 'Cancel' }).click();
  await expect(pill).toBeHidden();

  const lines = await transcript();
  await expect(lines.getByText('cards_approve: cancelled')).toBeVisible({ timeout: 30_000 });
  await expect(lines.getByRole('button', { name: `Could not approve ${KEPT}`, exact: true })).toBeVisible();
  expect(await columnOf(keptId)).toBe('Proposed');
  expect(await agentsOf(keptId)).toEqual([]);
  await invoke('settings.update', { patch: { orchestrator: { confirmSeconds: 3 } } });
  await ctx.page.getByRole('button', { name: 'Close the orchestrator panel' }).click();
});

test('the countdown runs out: the window goes to the board, the card is approved and pulses, and Autopilot starts its agent', async () => {
  test.setTimeout(150_000);
  const { page } = ctx;
  await askFromTheWall(APPROVED, approvedId);

  // Drive mode: from the Wall to the board, on the card, before the countdown; the pill names it.
  await expect(page.locator('[data-screen="artifacts"]')).toBeVisible({ timeout: 60_000 });
  const card = page.locator(`[data-card-id="${approvedId}"]`);
  await expect(card).toBeVisible();
  const pill = pillFor(APPROVED);
  await expect(pill).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('drive-banner')).toContainText('The orchestrator is driving');
  expect(await columnOf(approvedId)).toBe('Proposed');

  // Nobody answers it: it runs out, and the approved card pulses.
  await expect(card).toHaveAttribute('data-drive-pulse', '', { timeout: 30_000 });
  await expect(pill).toBeHidden();

  // Approved (the answer says so, and the panel's line opens the card), and Autopilot started an agent for this card.
  const line = (await transcript()).getByRole('button', { name: `Approved ${APPROVED}`, exact: true });
  await expect(line).toBeVisible({ timeout: 30_000 });
  await expect((await transcript()).getByText('cards_approve: approved')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await agentsOf(approvedId)).length, { timeout: 60_000 }).toBe(1);
  expect((await agentsOf(approvedId))[0]).toMatchObject({ title: APPROVED, autopilot: { boardId, cardId: approvedId } });
  await expect.poll(() => columnOf(approvedId), { timeout: 30_000 }).not.toBe('Proposed');

  // The cancelled card is still where it was, though Autopilot has been starting cards since.
  expect(await columnOf(keptId)).toBe('Proposed');
  expect(await agentsOf(keptId)).toEqual([]);
});

test('no console errors', async () => {
  expect(ctx.consoleErrors.filter((m) => !/Content Security Policy/.test(m))).toEqual([]);
});
