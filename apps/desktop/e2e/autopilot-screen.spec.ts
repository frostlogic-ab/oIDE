import { rm } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { LaunchedApp } from './app';
import { BOARD, CARD, gitIn, invoker, launchLineApp, makeLineRepo, openBoard, primaryNav, setupLine, type Agent, type Invoke } from './autopilot-setup';

/**
 * The Autopilot screen against a real run (wiki screen-autopilot.md): real Electron main + renderer with
 * tools/fake-claude. One card goes through the line as in e2e/autopilot-line.spec.ts (approved into the board's queue,
 * Autopilot switched on, the check failing once and the agent fixing it, the person merging from Review). Then the
 * rail's Autopilot shows it with the project in scope: Build 1 run, Checks → Build "Sent back · 1", 1 merged. Runs
 * lists the card; selecting it traces Checks → Build, its timeline goes submit → send-back → Verified → merge, and
 * Open card opens the board on the card. Last, a change made on the send-back edge (Send back at most: 2) reaches the
 * settings: `settings.get` and Settings › Agents say 2.
 *
 * `window.oide.invoke` is used only for the setup (project, checks, board, card) and to read state to wait on.
 */

let ctx: LaunchedApp;
let repo: string;

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-screen-');
  ctx = await launchLineApp(repo);
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

type Settings = { agents: { verification: { maxRounds: number } } };

/** The card through the line: Autopilot on from the board header, the gate Verified, the person merging from Review. */
async function runCardThroughLine(page: Page, invoke: Invoke, cardId: string): Promise<void> {
  const boardView = await openBoard(page);
  const autopilot = boardView.getByRole('switch', { name: 'Autopilot' });
  await autopilot.click();
  await expect(autopilot).toHaveAttribute('aria-checked', 'true');

  const agentOfCard = async () => ((await invoke('agents.list', undefined)) as Agent[]).find((a) => a.autopilot?.cardId === cardId);
  await expect.poll(async () => (await agentOfCard())?.id, { timeout: 30_000 }).toBeTruthy();
  const agent = (await agentOfCard())!;
  await expect.poll(async () => (await agentOfCard())?.verification?.state, { timeout: 90_000, intervals: [250] }).toBe('verified');
  expect((await agentOfCard())?.verification).toMatchObject({ state: 'verified', round: 1 });

  await primaryNav(page).getByRole('button', { name: 'Agents', exact: true }).click();
  const tile = page.locator(`article[data-agent-id="${agent.id}"]`);
  await tile.getByRole('link', { name: 'Review diff' }).click();
  const summary = page.getByRole('complementary', { name: 'Review summary' });
  await expect(summary.getByRole('heading', { name: CARD, level: 1 })).toBeVisible();
  await summary.getByRole('button', { name: /Merge worktree into main locally/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Merge into main?' });
  await expect(dialog.getByRole('button', { name: 'Merge', exact: true })).toBeEnabled({ timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 20_000 });
  await expect.poll(() => gitIn(repo)('ls-files'), { timeout: 15_000 }).toContain('fixed.txt');
  // The merged agent leaves the Wall; its run stays on the line.
  await expect.poll(async () => (await agentOfCard())?.id, { timeout: 15_000 }).toBeUndefined();
}

test('a card run through the line shows on the Autopilot screen, and a change made there saves', async () => {
  test.setTimeout(180_000);
  const { page } = ctx;
  const invoke = invoker(page);

  const { project, cardId } = await setupLine(invoke, repo);
  await runCardThroughLine(page, invoke, cardId);

  // 1. The rail's Autopilot, the project in scope: Build 1 run, Checks → Build sent back once, 1 merged.
  await primaryNav(page).getByRole('button', { name: 'Autopilot', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Project scope' }).getByRole('radio', { name: project.name, exact: true }).click();
  await expect(page.getByRole('heading', { name: project.name, level: 1 })).toBeVisible();
  const graph = page.getByTestId('line-graph');
  await expect(graph.locator('[data-stat="build"]')).toHaveText(/^1 run\b/, { timeout: 15_000 });
  await expect(graph.locator('[data-edge-label="checks-build"]')).toHaveText('Sent back · 1');
  await expect(page.getByTestId('line-outcomes')).toHaveText(/^1 merged · 0 discarded · 0 archived without a merge · 0 still open$/);

  // 2. Runs lists the card; selecting it traces Checks → Build and shows its timeline in order.
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByRole('tab', { name: 'Runs' }).click();
  const run = inspector.getByRole('listbox', { name: 'Runs' }).getByRole('option', { name: new RegExp(`^${CARD}, Merged`) });
  await expect(run).toHaveCount(1);
  await run.click();
  await expect(run).toHaveAttribute('aria-selected', 'true');
  const sendBack = graph.locator('path[data-edge="checks-build"]');
  await expect(sendBack).toHaveAttribute('data-traced', 'true');
  await expect(sendBack).toHaveAttribute('stroke', 'var(--color-accent)');

  const detail = inspector.getByRole('region', { name: 'Run' });
  await expect(detail.getByRole('heading', { name: CARD, level: 2 })).toBeVisible();
  const steps = await detail.getByRole('list', { name: 'Timeline' }).getByRole('listitem').allTextContents();
  const at = (re: RegExp) => steps.findIndex((s) => re.test(s));
  const submit = at(/^Checks · /);
  const sentBack = at(/^Build · .* · sent back$/);
  const verified = at(/^Verified · /);
  const shipped = at(/^Shipped · /);
  const merged = steps.length - 1;
  expect(steps[merged], steps.join(' | ')).toMatch(/^Merged · /);
  expect([submit, sentBack, verified, shipped].every((i) => i >= 0), steps.join(' | ')).toBe(true);
  expect(submit, steps.join(' | ')).toBeLessThan(sentBack);
  expect(sentBack).toBeLessThan(verified);
  expect(verified).toBeLessThan(shipped);
  expect(shipped).toBeLessThan(merged);

  // Open card: the board, open on that card.
  await detail.getByRole('button', { name: 'Open card' }).click();
  await expect(page.getByRole('region', { name: `${BOARD} (open)` })).toBeVisible();
  const card = page.getByRole('complementary', { name: 'Card' });
  await expect(card.getByRole('button', { name: `Delete ${CARD}` })).toBeVisible();

  // 3. The send-back edge: Send back at most 2 saves to the settings that Settings shows.
  const before = (await invoke('settings.get', undefined)) as Settings;
  expect(before.agents.verification.maxRounds).not.toBe(2);
  await primaryNav(page).getByRole('button', { name: 'Autopilot', exact: true }).click();
  await graph.locator('[data-edge-hit="checks-build"]').press('Enter');
  await inspector.getByRole('tab', { name: 'Overview' }).click();
  await expect(inspector.getByRole('heading', { name: 'Checks sends back to Build', level: 2 })).toBeVisible();
  await inspector.getByTestId('line-settings').getByRole('combobox', { name: 'Send back at most' }).selectOption('2');
  await expect.poll(async () => ((await invoke('settings.get', undefined)) as Settings).agents.verification.maxRounds, { timeout: 10_000 }).toBe(2);

  await primaryNav(page).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Agents', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Send back at most' })).toHaveValue('2');
});

test('no console errors', async () => {
  expect(ctx.consoleErrors.filter((m) => !/Content Security Policy/.test(m))).toEqual([]);
});
