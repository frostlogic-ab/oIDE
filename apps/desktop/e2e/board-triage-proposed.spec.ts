import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * Start triage under the plan column (kanban-boards.md › Triage proposed cards; ADR 0057 amendment 2026-12-21), as a
 * person sees it: real Electron main + renderer on tools/fake-claude (no login, no network). The board's plan column
 * is renamed "Inbox" and holds two cards; Start triage sits under Inbox and under no other column. A click goes
 * through `artifacts.triageProposed` to main's launch, and the board's Agent panel opens on the conversation
 * "Triage: 2 proposed cards" while the button reads Triaging….
 *
 * `window.oide.invoke` is used only for the setup (project, board, cards) and to read state to wait on.
 */

type Invoke = (command: string, input: unknown) => Promise<unknown>;
type Agent = { id: string; title: string; boardTriage?: true; artifactId?: string };

const BOARD = 'Triage board';
const PLAN = 'Inbox';
const CARDS = ['Add a CSV export', 'Show the last sync time'];

let ctx: LaunchedApp;
let repo: string;

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-triage-proposed-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo });
  // Wide enough for the board's six columns side by side.
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w) => w.setContentSize(1440, 900));
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const invoker = (page: Page) => (command: string, input: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

const primaryNav = (page: Page) => page.getByRole('navigation', { name: 'Primary' });

/** A board column (its card list "Inbox cards" and what sits under it: New card, Start triage). */
const columnOf = (page: Page, name: string) => page.getByRole('list', { name: `${name} cards`, exact: true }).locator('xpath=ancestor::li[1]');

test('Start triage under the renamed plan column starts the triage conversation in the Agent panel', async () => {
  test.setTimeout(90_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const project = (await invoke('projects.open', { path: repo })) as { id: string; trusted: boolean };
  expect(project.trusted).toBe(true);
  // A default board (Proposed, Approved, In progress, In review, Shipped, Won't do) whose plan column is renamed Inbox.
  const board = (await invoke('artifacts.create', { title: BOARD, kind: 'board', projectId: project.id, location: 'app-data' })) as { id: string };
  await invoke('artifacts.boardApply', {
    id: board.id,
    ops: [{ op: 'update_column', column: 'Proposed', name: PLAN }, ...CARDS.map((title) => ({ op: 'add_card', title, column: PLAN }))],
  });

  // The board opened from the Artifacts library.
  await primaryNav(page)
    .getByRole('link', { name: 'Artifacts' })
    .or(primaryNav(page).getByRole('button', { name: 'Artifacts' }))
    .first()
    .click();
  const view = page.getByRole('region', { name: `${BOARD} (open)` });
  await page.getByRole('tabpanel', { name: 'Artifacts' }).getByRole('button', { name: new RegExp(BOARD) }).click();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(view).toBeVisible();
  const inbox = columnOf(page, PLAN);
  for (const title of CARDS) await expect(inbox.getByRole('button', { name: title, exact: true })).toBeVisible();

  // Start triage is under Inbox, and under no other column (the board has exactly one).
  const start = inbox.getByRole('button', { name: `Start triage of 2 cards in ${PLAN}` });
  await expect(start).toBeVisible();
  await expect(start).toBeEnabled();
  await expect(view.getByRole('button', { name: /^Start triage/ })).toHaveCount(1);
  for (const other of ['Approved', 'In progress', 'In review', 'Shipped', "Won't do"]) {
    const col = columnOf(page, other);
    await expect(col.locator('[data-new-card]')).toBeVisible();
    await expect(col.getByRole('button', { name: /^Start triage|^Triaging/ })).toHaveCount(0);
  }

  // The click starts the triage agent: one board triage conversation, named for the two proposed cards.
  await start.click();
  await expect
    .poll(async () => ((await invoke('agents.list', undefined)) as Agent[]).filter((a) => a.boardTriage && a.artifactId === board.id).map((a) => a.title), {
      timeout: 15_000,
    })
    .toEqual(['Triage: 2 proposed cards']);

  // The Agent panel is open on that conversation, and the button now reads Triaging… (still only under Inbox).
  const panel = view.getByRole('complementary', { name: 'Agent' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('tablist', { name: 'Conversations' }).getByRole('tab', { name: /^Triage: 2 proposed cards/ })).toHaveAttribute('aria-selected', 'true');
  const triaging = inbox.getByRole('button', { name: 'Triaging…', exact: true });
  await expect(triaging).toBeVisible();
  await expect(triaging).toBeEnabled();
  await expect(view.getByRole('button', { name: /^Start triage/ })).toHaveCount(0);
  await expect(view.getByRole('button', { name: 'Triaging…', exact: true })).toHaveCount(1);
});
