import { rm } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import type { LaunchedApp } from './app';
import { BOARD, column, invoker, launchLineApp, makeLineRepo, openBoard, type Agent, type Invoke } from './autopilot-setup';

/**
 * Triage before dispatch (ADR 0057), as a person sees it: real Electron main + renderer with tools/fake-claude. With
 * Autopilot on and Settings › Agents › Autopilot › Triage approved cards on, the person moves two cards into Approved
 * with the keyboard. The board line says Triaging, the board's triage agent (fake-claude's `triage` scenario, picked
 * for any agent with the triage contract) shows in the Agent panel, fixes card A's wrong path with board_update and
 * gives it `ready`, and gives card B `needs_person`. Card A keeps the person's approval (triage's edit is not "Changed
 * since you approved it"), its panel shows What triage changed, and Autopilot starts a builder on it whose goal is the
 * triaged body. Card B says Needs you and never starts. With the setting off, an approved card starts with no triage.
 * The person pauses Autopilot from the status bar while reading the triage (the approval and triage rows show only
 * while a card is in Approved, and the builder could start 10 s after the triage agent ran), then resumes it.
 *
 * `window.oide.invoke` is used only for the setup (project, checks, settings, board, cards) and to read state to wait on.
 */

type TriageAgent = Agent & { boardTriage?: true; artifactId?: string; archived?: boolean };

/** Card A: a wrong path the triage agent corrects (the marker is fake-claude's script, dropped by its edit). */
const CARD_A = 'Add the feature file';
const BODY_A = 'Add `src/feature.txt` at the project root.\n\n[fake-triage:fix src/feature.txt => feature.txt]';
const TRIAGED_A = 'Add `feature.txt` at the project root.';
/** Card B: too big, so triage sends it back to the person. */
const CARD_B = 'Rewrite the importer and the exporter';
const NOTE_B = 'Too big for one sitting: split the importer from the exporter.';
const BODY_B = `Rewrite the whole importer and the whole exporter.\n\n[fake-triage:needs_person ${NOTE_B}]`;

/** The project trusted, its checks accepted, one agent at a time, triage on or off; a default board (Proposed, Approved, …). */
async function setup(invoke: Invoke, repo: string, triage: boolean, cards: Array<{ title: string; body: string }>) {
  const project = (await invoke('projects.open', { path: repo })) as { id: string; trusted: boolean };
  expect(project.trusted).toBe(true);
  const info = (await invoke('checks.forProject', { projectId: project.id })) as { hash: string };
  await invoke('checks.accept', { projectId: project.id, hash: info.hash });
  await invoke('settings.update', { patch: { agents: { maxRunning: 1, autopilot: { triage } } } });
  const board = (await invoke('artifacts.create', { title: BOARD, kind: 'board', projectId: project.id, location: 'app-data' })) as { id: string };
  // The cards wait in Proposed: the person approves them by moving them into Approved, in the UI.
  const added = (await invoke('artifacts.boardApply', { id: board.id, ops: cards.map((c) => ({ op: 'add_card', title: c.title, column: 'Proposed', body: c.body })) })) as {
    approved?: string[];
    results: Array<{ cardId?: string }>;
  };
  expect(added.approved ?? []).toEqual([]);
  return { boardId: board.id, cardIds: added.results.map((r) => r.cardId!) };
}

/** Autopilot on from the board header (the first switch-on's confirmation is answered by OIDE_E2E_CONFIRM). */
async function autopilotOn(page: Page) {
  const boardView = await openBoard(page);
  const autopilot = boardView.getByRole('switch', { name: 'Autopilot' });
  await expect(autopilot).toHaveAttribute('aria-checked', 'false');
  await autopilot.click();
  await expect(autopilot).toHaveAttribute('aria-checked', 'true');
  return boardView;
}

/** The person approves a card: Alt+→ on it in Proposed moves it into Approved (the next column). */
async function approve(page: Page, title: string) {
  await column(page, 'Proposed').getByRole('button', { name: title, exact: true }).press('Alt+ArrowRight');
  await expect(column(page, 'Approved').getByRole('button', { name: title, exact: true })).toBeVisible();
}

const agents = async (invoke: Invoke) => (await invoke('agents.list', undefined)) as TriageAgent[];
const triageAgents = async (invoke: Invoke, boardId: string) => (await agents(invoke)).filter((a) => a.boardTriage && a.artifactId === boardId);
const builderOf = async (invoke: Invoke, cardId: string) => (await agents(invoke)).find((a) => a.autopilot?.cardId === cardId);
/** What oIDE gave the agent as its first message (for a builder: the goal built from its card). */
async function goalOf(invoke: Invoke, agentId: string): Promise<string> {
  const events = (await invoke('agents.events', { agentId, limit: 5000 })) as Array<{ type: string; text?: string }>;
  return events.find((e) => e.type === 'user-text')?.text ?? '';
}

test.describe('triage on', () => {
  let ctx: LaunchedApp;
  let repo: string;

  test.beforeAll(async () => {
    repo = makeLineRepo('oide-e2e-triage-');
    ctx = await launchLineApp(repo);
  });

  test.afterAll(async () => {
    await ctx?.close();
    await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  });

  test('approved cards are triaged in the board chat; the ready one starts with its triaged body, keeping the approval', async () => {
    // New approvals coalesce for 30 s before the triage round, and the builder keeps the pace after the triage start.
    test.setTimeout(240_000);
    const { page } = ctx;
    const invoke = invoker(page);
    const { boardId, cardIds } = await setup(invoke, repo, true, [
      { title: CARD_A, body: BODY_A },
      { title: CARD_B, body: BODY_B },
    ]);
    const [cardA, cardB] = cardIds as [string, string];

    // 1. Autopilot on, then the person moves both cards into Approved.
    const boardView = await autopilotOn(page);
    await approve(page, CARD_A);
    await approve(page, CARD_B);

    // 2. The board line says triaging, and each approved card shows Triaging, not Next.
    const line = boardView.getByTestId('autopilot-line');
    await expect(line).toHaveText('Triaging 2 approved cards…', { timeout: 15_000 });
    const tileA = column(page, 'Approved').locator(`[data-card-id="${cardA}"]`);
    const tileB = column(page, 'Approved').locator(`[data-card-id="${cardB}"]`);
    await expect(tileA.getByText(/^Triaging/)).toBeVisible();
    await expect(tileB.getByText(/^Triaging/)).toBeVisible();
    await expect(tileA.getByText(/^Next/)).toHaveCount(0);

    // 3. After the 30 s coalescing, one triage conversation for both cards, and no builder yet. The person pauses
    // Autopilot from the status bar to read the triage: a builder could start 10 s after the triage agent ran, and
    // the card's approval and triage rows show only while it is in Approved. Pause holds starts, not the triage turn.
    await expect.poll(async () => (await triageAgents(invoke, boardId)).length, { timeout: 60_000, intervals: [250] }).toBe(1);
    await page.getByRole('button', { name: 'Pause Autopilot' }).click();
    await expect(page.getByRole('button', { name: 'Resume Autopilot' })).toBeVisible();
    const [triage] = await triageAgents(invoke, boardId);
    expect(triage!.title).toBe('Triage: 2 approved cards');
    expect(await builderOf(invoke, cardA)).toBeUndefined();

    // 4. The board's Agent panel shows the triage conversation, opened from the line's Open triage.
    await boardView.getByTestId('open-triage').click();
    const panel = page.getByRole('complementary', { name: 'Agent' });
    await expect(panel.getByRole('tablist', { name: 'Conversations' }).getByRole('tab', { name: /^Triage: 2 approved cards/ })).toHaveAttribute('aria-selected', 'true');
    // The fake turn's closing lines: one per card, its verdict and what it changed.
    await expect(panel.getByText(`${cardA}: ready (replaced src/feature.txt with feature.txt)`)).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByText(`${cardB}: needs_person (unchanged)`)).toBeVisible();

    // 5. Card A is next (the only one triaged ready), still approved by the person, and What triage changed shows the
    // path triage corrected.
    await expect(line).toHaveText(`Paused · next: ${CARD_A}`, { timeout: 15_000 });
    await expect(tileA.getByText(/^Triaging/)).toHaveCount(0);
    await expect(tileA.getByText(/^Next/)).toBeVisible();
    await expect(tileA.getByText('Changed since approved', { exact: true })).toHaveCount(0);
    await tileA.getByRole('button', { name: CARD_A, exact: true }).click();
    const cardPanel = page.getByRole('complementary', { name: 'Card', exact: true });
    await expect(cardPanel.getByRole('region', { name: 'Approval' })).toContainText('Approved by you');
    await expect(cardPanel.getByText('Changed since you approved it')).toHaveCount(0);
    await expect(cardPanel.getByRole('region', { name: 'Triage' })).toContainText('Triaged: ready');
    const changed = cardPanel.getByRole('region', { name: 'What triage changed' });
    await expect(changed).toBeVisible();
    const diff = changed.getByRole('list', { name: 'Description changes' });
    await expect(diff.getByRole('listitem').filter({ hasText: 'src/feature.txt' }).first()).toBeVisible();
    await expect(diff.getByRole('listitem').filter({ hasText: TRIAGED_A })).toBeVisible();

    // 6. Card B: Needs you on the board, the agent's note in its panel, and its approval kept too.
    await expect(tileB.getByText(/^Needs you/)).toBeVisible();
    await tileB.getByRole('button', { name: CARD_B, exact: true }).click();
    const cardPanelB = page.getByRole('complementary', { name: 'Card', exact: true });
    await expect(cardPanelB.getByTestId('triage-note')).toHaveText(`Triage: needs you — ${NOTE_B}`);
    await expect(cardPanelB.getByRole('region', { name: 'Approval' })).toContainText('Approved by you');
    await cardPanelB.getByRole('button', { name: 'Close the card' }).click();

    // 7. The person resumes, and Autopilot starts a builder on card A with no other approval: the card moves to In
    // progress, and the goal is the triaged body, not the one the person approved.
    expect(await builderOf(invoke, cardA)).toBeUndefined();
    await page.getByRole('button', { name: 'Resume Autopilot' }).click();
    await expect.poll(async () => (await builderOf(invoke, cardA))?.id, { timeout: 120_000, intervals: [500] }).toBeTruthy();
    const builder = (await builderOf(invoke, cardA))!;
    expect(builder.autopilot).toMatchObject({ boardId, cardId: cardA });
    await expect(column(page, 'In progress').getByRole('button', { name: CARD_A, exact: true })).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => goalOf(invoke, builder.id), { timeout: 15_000 }).toContain(TRIAGED_A);
    const goal = await goalOf(invoke, builder.id);
    expect(goal).not.toContain('src/feature.txt');
    expect(goal).not.toContain('fake-triage');

    // 8. Card B never starts: it waits in Approved for the person, and only one triage conversation ran.
    await expect(column(page, 'Approved').getByRole('button', { name: CARD_B, exact: true })).toBeVisible();
    expect(await builderOf(invoke, cardB)).toBeUndefined();
    expect((await agents(invoke)).filter((a) => a.autopilot)).toHaveLength(1);
    expect(await triageAgents(invoke, boardId)).toHaveLength(1);
  });

  test('no console errors', async () => {
    expect(ctx.consoleErrors.filter((m) => !/Content Security Policy/.test(m))).toEqual([]);
  });
});

test.describe('triage off', () => {
  let ctx: LaunchedApp;
  let repo: string;

  test.beforeAll(async () => {
    repo = makeLineRepo('oide-e2e-triage-off-');
    ctx = await launchLineApp(repo);
  });

  test.afterAll(async () => {
    await ctx?.close();
    await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  });

  test('with Triage approved cards off, an approved card starts with no triage conversation', async () => {
    test.setTimeout(120_000);
    const { page } = ctx;
    const invoke = invoker(page);
    const { boardId, cardIds } = await setup(invoke, repo, false, [{ title: CARD_A, body: BODY_A }]);
    const [cardA] = cardIds as [string];

    const boardView = await autopilotOn(page);
    await approve(page, CARD_A);
    // No 30 s wait for a triage round: the card starts as approved, its body as the person wrote it.
    await expect(column(page, 'In progress').getByRole('button', { name: CARD_A, exact: true })).toBeVisible({ timeout: 30_000 });
    const builder = (await builderOf(invoke, cardA))!;
    expect(builder).toBeTruthy();
    await expect.poll(() => goalOf(invoke, builder.id), { timeout: 15_000 }).toContain('Add `src/feature.txt` at the project root.');
    expect(await triageAgents(invoke, boardId)).toEqual([]);
    await expect(boardView.getByTestId('open-triage')).toHaveCount(0);
    await expect(boardView.getByTestId('autopilot-line')).not.toHaveText(/Triag/);
  });

  test('no console errors', async () => {
    expect(ctx.consoleErrors.filter((m) => !/Content Security Policy/.test(m))).toEqual([]);
  });
});
