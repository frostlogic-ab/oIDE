import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * Drive mode (wiki orchestrator.md › Drive or background) in the built app: the person asks the orchestrator (the fake
 * CLI's `oide-invoke` scenario) to move a card while the window is on the Wall. Before the move the window goes to the
 * board, "The orchestrator is driving" shows, the card pulses once it moved, and the banner goes when the turn ends.
 */

let ctx: LaunchedApp;
let repo: string;

type Invoke = (command: string, input: unknown) => Promise<unknown>;
const invoker = (page: Page) => (command: string, input?: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-drive-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo });
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w) => w.setContentSize(1280, 800));
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('drive mode: the window goes to the board, the moved card pulses, and the banner shows while it drives', async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const project = (await invoke('projects.open', { path: repo })) as { id: string };
  const board = (await invoke('artifacts.create', { title: 'Drive board', kind: 'board', projectId: project.id, location: 'app-data' })) as { id: string };
  const columns = (JSON.parse(((await invoke('artifacts.get', { id: board.id })) as { content: string }).content) as { columns: Array<{ name: string }> }).columns.map((c) => c.name);
  const [from, to] = columns;
  const added = (await invoke('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Fix the header', column: from }] })) as { results: Array<{ cardId?: string }> };
  const cardId = added.results[0]!.cardId!;
  // Settings › Orchestrator: on, drive by default, slow enough to watch.
  await invoke('settings.update', { patch: { orchestrator: { enabled: true, presentation: 'drive', driveSpeed: 'slow' } } });

  // The person is on the Wall.
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents' }).click();
  await expect(page.locator('[data-screen="wall"]')).toBeVisible();

  const move = { command: 'artifacts.boardApply', input: { id: board.id, ops: [{ op: 'move_card', cardId, column: to }] } };
  await invoke('orchestrator.send', { text: `Move Fix the header to ${to}. [fake-scenario:oide-invoke]\nfake-invoke: ${JSON.stringify(move)}`, source: 'text' });

  // Before the move: the window goes to the board, open on the card, and the banner shows.
  await expect(page.locator('[data-screen="artifacts"]')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('drive-banner')).toContainText('The orchestrator is driving');
  const card = page.locator(`[data-card-id="${cardId}"]`);
  await expect(card).toBeVisible();
  // After it: the card is in its new column and pulses.
  await expect(card).toHaveAttribute('data-drive-pulse', '', { timeout: 15_000 });
  const moved = JSON.parse(((await invoke('artifacts.get', { id: board.id })) as { content: string }).content) as { columns: Array<{ id: string; name: string }>; cards: Array<{ id: string; column: string }> };
  expect(moved.columns.find((c) => c.id === moved.cards.find((c2) => c2.id === cardId)?.column)?.name).toBe(to);
  // The turn ends: the drive banner goes; the window stays on the board.
  await expect(page.getByTestId('drive-banner')).toBeHidden({ timeout: 30_000 });
  await expect(page.locator('[data-screen="artifacts"]')).toBeVisible();
});
