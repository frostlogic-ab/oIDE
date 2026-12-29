import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * The orchestrator on the Autopilot screen (wiki orchestrator.md › The Autopilot line) in the built app: the fake CLI's
 * `oide-invoke` scenario opens the Review stage with `ui_open`, then sets send back at most to 2 in drive mode. The
 * window shows Review over 30 days, then the send-back edge with its row pulsing, and the setting is saved. Then it
 * switches Autopilot on for a board of a project with no checks: the board opens with its readiness panel.
 */

let ctx: LaunchedApp;
let repo: string;

type Invoke = (command: string, input: unknown) => Promise<unknown>;
const invoker = (page: Page) => (command: string, input?: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-orch-line-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  // OIDE_E2E_CONFIRM answers the native dialog of Autopilot's first switch-on.
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo, OIDE_E2E_CONFIRM: 'accept' });
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w) => w.setContentSize(1280, 800));
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('the orchestrator opens Review on the Autopilot line, then sets send back at most to 2 there in drive mode', async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  const invoke = invoker(page);
  await invoke('projects.open', { path: repo });
  // Settings › Orchestrator: on, drive by default, slow enough to watch; the reviewer on, so Review is a live stage.
  // No Always allow: ui_open is pre-allowed for the orchestrator, so a prompt here would fail the test.
  await invoke('settings.update', {
    patch: {
      orchestrator: { enabled: true, presentation: 'drive', driveSpeed: 'slow', confirmSeconds: 15 },
      agents: { verification: { reviewer: true, maxRounds: 3 } },
    },
  });

  // The person is on the Wall.
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents' }).click();
  await expect(page.locator('[data-screen="wall"]')).toBeVisible();

  // First request: "show me Review over the last 30 days" (ui_open).
  const open = { target: 'autopilot', node: 'review', range: '30d' };
  await invoke('orchestrator.send', { text: `Show me Review over 30 days. [fake-scenario:oide-invoke]
fake-ui-open: ${JSON.stringify(open)}`, source: 'text' });

  // The Autopilot screen with Review selected, over 30 days.
  await expect(page.locator('[data-screen="autopilot"]')).toBeVisible({ timeout: 60_000 });
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await expect(inspector.getByRole('heading', { name: 'Review', exact: true })).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Time range' }).getByRole('radio', { name: '30 days' })).toHaveAttribute('aria-checked', 'true');
  // The turn ends: the drive banner goes.
  await expect(page.getByTestId('drive-banner')).toBeHidden({ timeout: 30_000 });

  // Second request: "send work back at most twice" (settings.update, in drive mode).
  const change = { command: 'settings.update', input: { patch: { agents: { verification: { maxRounds: 2 } } } } };
  await invoke('orchestrator.send', { text: `Send work back at most twice. [fake-scenario:oide-invoke]
fake-invoke: ${JSON.stringify(change)}`, source: 'text' });

  // Drive mode, before the change: the window goes to the send-back edge, and the countdown asks (it is kept as it was).
  await expect(inspector.getByRole('heading', { name: 'Checks sends back to Build' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('drive-banner')).toContainText('The orchestrator is driving');
  const pill = page.getByRole('group', { name: 'Confirm: Change Send back at most to 2' });
  await expect(pill).toBeVisible({ timeout: 30_000 });
  await pill.getByRole('button', { name: 'Now' }).click();

  // After it: the row pulses, and the setting is saved.
  const row = inspector.locator('[data-setting="agents.verification.maxRounds"]');
  await expect(row).toHaveAttribute('data-drive-pulse', '', { timeout: 15_000 });
  await expect(row.getByRole('combobox', { name: 'Send back at most' })).toHaveValue('2');
  const saved = (await invoke('settings.get')) as { agents: { verification: { maxRounds: number } } };
  expect(saved.agents.verification.maxRounds).toBe(2);
  // The turn ends: the drive banner goes; the window stays on the line.
  await expect(page.getByTestId('drive-banner')).toBeHidden({ timeout: 30_000 });
  await expect(page.locator('[data-screen="autopilot"]')).toBeVisible();
});

test('the orchestrator switches Autopilot on while the project has no checks: the board opens with its readiness panel', async () => {
  test.setTimeout(120_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const project = (await invoke('projects.open', { path: repo })) as { id: string };
  const board = (await invoke('artifacts.create', { title: 'Voice board', kind: 'board', projectId: project.id, location: 'app-data' })) as { id: string };
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents' }).click();
  await expect(page.locator('[data-screen="wall"]')).toBeVisible();

  const command = { command: 'autopilot.setEnabled', input: { boardId: board.id, enabled: true } };
  await invoke('orchestrator.send', { text: `Switch Autopilot on for the voice board. [fake-scenario:oide-invoke]
fake-invoke: ${JSON.stringify(command)}`, source: 'text' });

  // The Autopilot screen while it runs, then the board with what is missing.
  const panel = page.getByTestId('readiness-panel');
  await expect(panel).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('region', { name: 'Voice board (open)' })).toBeVisible();
  await expect(panel.getByText('No checks declared: nothing tests the work before you see it.')).toBeVisible();
  // It went on all the same.
  const { boards } = (await invoke('autopilot.status', { boardId: board.id })) as { boards: Array<{ boardId: string; enabled: boolean }> };
  expect(boards.find((b) => b.boardId === board.id)?.enabled).toBe(true);
  await expect(page.getByTestId('drive-banner')).toBeHidden({ timeout: 30_000 });
  await expect(panel).toBeVisible();
});
