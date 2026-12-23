import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * Push-to-talk while an iframe has the keyboard focus (wiki voice-in.md): a design preview and an extension panel.
 *
 * Playwright's own keyboard skips `before-input-event`, so the keys are sent with Electron's `sendInputEvent`. That
 * delivers them to the window's page even when an iframe has the focus, where a real key goes only to the iframe:
 * `keysStayInIframe` puts that back, so only main can tell the window about the shortcut here.
 */

type Invoke = (command: string, input: unknown) => Promise<unknown>;
const invoke = (page: Page, command: string, input?: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

/** Runs in the page before the app: real keys never reach it while an iframe has the focus; and a silent microphone. */
function keysStayInIframe() {
  if (window.top !== window) return;
  for (const type of ['keydown', 'keypress', 'keyup']) {
    window.addEventListener(type, (e) => document.activeElement?.tagName === 'IFRAME' && e.stopImmediatePropagation(), true);
  }
  navigator.mediaDevices.getUserMedia = async () => new AudioContext({ sampleRate: 16_000 }).createMediaStreamDestination().stream;
}

let ctx: LaunchedApp;
let repo: string;

test.beforeAll(async () => {
  repo = mkdtempSync(join(tmpdir(), 'oide-e2e-ptt-frame-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo, OIDE_E2E_STT: 'Open the board.' });
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w) => w.setContentSize(1440, 900));
  await invoke(ctx.page, 'settings.update', { patch: { orchestrator: { enabled: true } } });
  await ctx.page.addInitScript(keysStayInIframe);
  await ctx.page.reload();
  await expect(ctx.page.getByRole('navigation', { name: 'Primary' })).toBeVisible({ timeout: 15_000 });
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

type Mod = 'control' | 'isautorepeat';
async function key(type: 'keyDown' | 'keyUp', keyCode: string, modifiers: Mod[] = []) {
  const win = await ctx.app.browserWindow(ctx.page);
  await win.evaluate((w, e) => w.webContents.sendInputEvent(e), { type, keyCode, modifiers });
}
const focusInFrame = async () => (await ctx.app.browserWindow(ctx.page)).evaluate((w) => !!w.webContents.focusedFrame?.parent);
const pressShortcut = async () => {
  await key('keyDown', 'Control', ['control']);
  await key('keyDown', 'Space', ['control']);
};
const releaseShortcut = async () => {
  await key('keyUp', 'Space', ['control']);
  await key('keyUp', 'Control');
};

/** With an iframe focused (`focus()`: a scripted click does not always move the browser's focus): hold and let go, tap and press again, Esc, and the window losing focus during a hold. */
async function talksFromTheFrame(page: Page) {
  await expect.poll(focusInFrame).toBe(true);
  const listening = page.getByRole('status', { name: 'Voice' }).filter({ hasText: 'Esc cancels' });
  await expect(listening).toBeHidden();

  // Held: listens until the key goes up.
  await pressShortcut();
  await expect(listening).toBeVisible();
  await key('keyDown', 'Space', ['control', 'isautorepeat']);
  await page.waitForTimeout(400);
  await expect(listening).toBeVisible();
  await releaseShortcut();
  await expect(listening).toBeHidden();

  // Tapped: keeps listening, until the next press. (Both keys in one go: a tap is under 300 ms.)
  const win = await ctx.app.browserWindow(ctx.page);
  const tap = () =>
    win.evaluate((w) => {
      w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Space', modifiers: ['control'] });
      w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Space', modifiers: ['control'] });
    });
  await tap();
  await expect(listening).toBeVisible();
  await page.waitForTimeout(400);
  await expect(listening).toBeVisible();
  await tap();
  await expect(listening).toBeHidden();

  // Esc cancels.
  await tap();
  await expect(listening).toBeVisible();
  await key('keyDown', 'Escape');
  await key('keyUp', 'Escape');
  await expect(listening).toBeHidden();

  // Another app takes the focus while the key is down: the hold ends.
  await pressShortcut();
  await expect(listening).toBeVisible();
  await page.waitForTimeout(400);
  await win.evaluate((w) => w.emit('blur'));
  await expect(listening).toBeHidden();
  await expect.poll(focusInFrame).toBe(true);
}

test('push-to-talk works while a design preview has the focus', async () => {
  const { page } = ctx;
  await invoke(page, 'artifacts.create', { title: 'E2E talk design', kind: 'design', location: 'app-data', content: '<!doctype html><html><body><h1>Pricing</h1><button>Buy</button></body></html>' });
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await nav.getByRole('link', { name: 'Artifacts' }).or(nav.getByRole('button', { name: 'Artifacts' })).first().click();
  await page.getByRole('button', { name: /E2E talk design/ }).first().dblclick();
  const iframe = page.getByRole('region', { name: 'E2E talk design (open)' }).locator('iframe');
  await expect(iframe.contentFrame().getByRole('button', { name: 'Buy' })).toBeVisible({ timeout: 20_000 });
  await iframe.focus();
  await talksFromTheFrame(page);
  await pressShortcut();
  await expect(page.getByRole('status', { name: 'Voice' })).toContainText('Listening');
  await page.screenshot({ path: join(import.meta.dirname, '../test-results', 'push-to-talk-frame.png') });
  await releaseShortcut();
});

test('push-to-talk works while an extension panel has the focus', async () => {
  const { page } = ctx;
  const project = (await invoke(page, 'projects.open', { path: repo })) as { id: string };
  await invoke(page, 'agents.spawn', {
    projectId: project.id,
    title: 'Preview the app',
    goal: 'Check the dev server',
    mode: 'acceptEdits',
    strategy: { kind: 'single', lead: { model: 'sonnet' } },
  });
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents' }).click();
  await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+K`);
  const bar = page.getByRole('dialog', { name: 'Command bar' });
  await page.keyboard.type('Jump to session');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Preview the app');
  await expect(bar.getByRole('option').first()).toContainText('Preview the app');
  await page.keyboard.press('Enter');
  const inspector = page.getByRole('complementary', { name: 'Inspector' });
  await inspector.getByRole('tab', { name: 'Preview' }).click();
  const iframe = inspector.locator('iframe[title="Preview"]');
  await expect(iframe.contentFrame().getByRole('textbox', { name: 'Local URL' })).toBeVisible({ timeout: 20_000 });
  await iframe.focus();
  await talksFromTheFrame(page);
});

test('with the focus in the page, one press opens one session', async () => {
  const { page } = ctx;
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents' }).click();
  await expect.poll(focusInFrame).toBe(false);
  const seen = await page.evaluateHandle(() => {
    const kinds: string[] = [];
    const oide = (window as unknown as { oide: { on(e: string, cb: (p: { kind: string; state?: string }) => void): void } }).oide;
    oide.on('voice.event', (e) => kinds.push(e.state ? `${e.kind}:${e.state}` : e.kind));
    return kinds;
  });
  const pill = page.getByRole('status', { name: 'Voice' }).filter({ hasText: 'Esc cancels' });
  await pressShortcut();
  await expect(pill).toBeVisible();
  await page.waitForTimeout(400);
  await releaseShortcut();
  await expect(pill).toBeHidden();
  const kinds = await seen.jsonValue();
  expect(kinds.filter((k) => k === 'state:listening')).toHaveLength(1);
  expect(kinds).not.toContain('press');
  expect(kinds).not.toContain('release');
});
