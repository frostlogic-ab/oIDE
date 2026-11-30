import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { AGY_REPLAY, FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * Antigravity in the real app (ADR 0029): Settings grouped by agent CLI, Settings › Antigravity finding
 * the user's `agy`, and an Antigravity agent whose permission request shows on its Wall tile. `agy` is
 * the replayer of real agy 1.5.20 recordings (tools/agy-fixtures), picked through Extra flags.
 */

let ctx: LaunchedApp;
let repo: string;
type Invoke = (command: string, input: unknown) => Promise<unknown>;

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-agy-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_AGY_PATH: AGY_REPLAY, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo, OIDE_E2E_CONFIRM: 'accept' });
});

test.afterAll(async () => {
  await ctx?.close();
  rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const shot = async (name: string) => {
  if (process.env.OIDE_E2E_SHOTS) await ctx.page.screenshot({ path: join(process.env.OIDE_E2E_SHOTS, `${name}.png`) });
};

test('Settings lists each agent CLI on its own, and Antigravity finds agy and its version', async () => {
  const { page } = ctx;
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Settings' }).click();
  const nav = page.getByRole('navigation', { name: 'Settings' });
  const clis = nav.getByRole('group', { name: 'Agent CLIs' });
  await expect(clis.getByRole('button', { name: 'Claude Code' })).toBeVisible();
  await expect(clis.getByRole('button', { name: 'Antigravity' })).toBeVisible();
  await expect(nav.getByRole('group', { name: 'Work' }).getByRole('button', { name: 'Agents' })).toBeVisible();
  await expect(nav.getByRole('group', { name: 'App' }).getByRole('button', { name: 'Privacy' })).toBeVisible();

  await expect(page.getByRole('tab', { name: 'CLI & accounts' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'Models' }).click();
  await expect(page.getByText('Default focus')).toBeVisible();

  await clis.getByRole('button', { name: 'Antigravity' }).click();
  await expect(page.getByRole('heading', { name: 'Antigravity', exact: true })).toBeVisible();
  await expect(page.getByText('Antigravity CLI found')).toBeVisible();
  await expect(page.getByText(/· 1\.5\.20$/)).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Model' }).getByRole('option', { name: 'Gemini 3.8 Flash (Low)' })).toBeAttached();
  await shot('settings-antigravity');
});

test('an Antigravity agent asks on its Wall tile, and the answer goes back to agy', async () => {
  const { page } = ctx;
  const invoke = (command: string, input: unknown) => page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);
  await invoke('settings.update', { patch: { antigravity: { extraFlags: '--replay-fixture=deny' } } });
  const project = (await invoke('projects.open', { path: repo })) as { id: string };
  const [agent] = (await invoke('agents.spawn', {
    provider: 'antigravity',
    projectId: project.id,
    title: 'E2E Antigravity',
    goal: 'Run git log --oneline -1',
    mode: 'default',
    strategy: { kind: 'single', lead: { model: 'default' } },
  })) as Array<{ id: string; provider?: string }>;
  expect(agent!.provider).toBe('antigravity');
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents' }).click();
  const prompt = page.getByRole('group', { name: 'Permission: Run git log --oneline -1' });
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  await shot('wall-antigravity-permission');
  await prompt.getByRole('button', { name: /Deny/ }).click();
  await expect
    .poll(async () => ((await invoke('agents.list', undefined)) as Array<{ id: string; status: string }>).find((a) => a.id === agent!.id)?.status, { timeout: 30_000 })
    .toBe('has-question');
  expect(ctx.consoleErrors).toEqual([]);
});