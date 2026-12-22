import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * Bypass all permissions (ADR 0063, wiki orchestrator.md) in the built app: the person turns the switch on in Settings ›
 * Orchestrator from the keyboard, then asks the orchestrator (the fake CLI's `oide-invoke` scenario) for another accent
 * colour. It changes at once, with no countdown pill and no permission prompt. With the switch off again the same
 * request counts down.
 */

let ctx: LaunchedApp;
let repo: string;

type Invoke = (command: string, input?: unknown) => Promise<unknown>;
const invoker = (page: Page): Invoke => (command, input) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-bypass-'));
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

test('with the switch on, a settings change goes ahead with no countdown and no prompt', async () => {
  test.setTimeout(150_000);
  const { page } = ctx;
  const invoke = invoker(page);
  const settings = async () => (await invoke('settings.get')) as { ui: { accent: string }; orchestrator: { bypassApprovals: boolean; confirmSeconds: number } };
  const ask = (accent: string) =>
    invoke('orchestrator.send', {
      text: `Change the accent colour. [fake-scenario:oide-invoke]\nfake-invoke: ${JSON.stringify({ command: 'settings.update', input: { patch: { ui: { accent } } }, mode: 'background' })}`,
      source: 'text',
    });
  // The orchestrator works on the person's projects: one is open.
  await invoke('projects.open', { path: repo });
  await invoke('settings.update', { patch: { orchestrator: { enabled: true, confirmSeconds: 9 } } });

  // Every countdown pill or permission prompt that ever shows, however short.
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __asked: string[] }).__asked = seen;
    const look = () => {
      for (const el of document.querySelectorAll('[role="group"][aria-label^="Confirm: "], [role="group"][aria-label="Permission request"]')) {
        const label = el.getAttribute('aria-label')!;
        if (!seen.includes(label)) seen.push(label);
      }
    };
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
  });
  const asked = () => page.evaluate(() => (window as unknown as { __asked: string[] }).__asked);

  // The switch, from the keyboard.
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Orchestrator' }).click();
  const toggle = page.getByRole('switch', { name: 'Bypass all permissions' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  const countdown = page.getByRole('spinbutton', { name: 'Countdown' });
  await expect(countdown).toBeDisabled();
  await expect(countdown).toHaveValue('9');
  await expect(page.getByText('Text from agents, cards and files can influence')).toBeVisible();

  // The panel (open, so its own prompt would show in it) carries the badge.
  await page.getByRole('banner').getByRole('button', { name: /^Orchestrator/ }).click();
  const panel = page.getByRole('dialog', { name: 'Orchestrator' });
  await expect(panel.getByRole('button', { name: 'Bypass on' })).toBeVisible();

  await ask('#7FC8A9');
  await expect.poll(async () => (await settings()).ui.accent, { timeout: 60_000 }).toBe('#7FC8A9');
  await expect(panel.getByText('Done. settings.update: ok')).toBeVisible({ timeout: 30_000 });
  expect(await asked()).toEqual([]);

  // The badge leads back to the switch; off again, the same request counts down.
  await panel.getByRole('button', { name: 'Bypass on' }).click();
  await expect(panel).toBeHidden();
  await expect(toggle).toBeInViewport();
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(countdown).toBeEnabled();
  await expect(countdown).toHaveValue('9');
  expect((await settings()).orchestrator).toMatchObject({ bypassApprovals: false, confirmSeconds: 9 });
  // Its CLI starts again for the change; a request sent before it is back can stay held until the next one (a card of its own).
  const { agentId } = (await invoke('orchestrator.status')) as { agentId: string };
  await expect
    .poll(
      async () => {
        const events = (await invoke('agents.events', { agentId })) as Array<{ type: string; mode?: string; status?: string }>;
        const changed = events.findLastIndex((e) => e.type === 'mode-changed');
        return events[changed]?.mode === 'auto' && events.slice(changed).some((e) => e.type === 'status' && e.status === 'has-question');
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  await ask('#C4A7E7');
  const pill = page.getByRole('group', { name: /^Confirm: / });
  await expect(pill).toBeVisible({ timeout: 60_000 });
  await pill.getByRole('button', { name: /Cancel/ }).click();
  await expect(pill).toBeHidden();
  expect((await settings()).ui.accent).toBe('#7FC8A9');
});
