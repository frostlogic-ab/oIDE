import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { realtimeFallbackMessage, VOICE_PRESS_LINES } from '@oide/protocol';
import { invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Talking to the orchestrator in web mode (wiki web-mode.md › The microphone), in a real browser on the built web server.
 * Chromium's fake microphone plays a recorded request over and over (4.2 s, its last 1.5 s quiet); its audio goes over
 * HTTP to the server, where `OIDE_E2E_STT` stands in for the speech model.
 */

const WAV = resolve(import.meta.dirname, '../src/main/voice/fixtures/create-a-design.wav');
const SAYS = 'Which projects are open?';
/** A name for this computer that is not localhost, so the browser gives its plain HTTP page no microphone. */
const PLAIN_HOST = 'oide-server.test';

let ctx: LaunchedWebApp;
let repo: string;

const invoke = (command: string, input?: unknown) => invoker(ctx.page)(command, input);
const pill = (page: Page) => page.getByRole('status', { name: 'Voice' });
const button = (page: Page) => page.getByRole('button', { name: /^Orchestrator, / });
/** The requests in the conversation so far. */
const asked = async (page: Page) => {
  const { events } = (await invoker(page)('orchestrator.thread', { limit: 200 })) as { events: Array<{ type: string; text?: string }> };
  return events.filter((e) => e.type === 'user-text' && e.text === SAYS).length;
};
const shot = async (page: Page, name: string) => {
  if (process.env.OIDE_E2E_SHOTS) await page.screenshot({ path: join(process.env.OIDE_E2E_SHOTS, `web-voice-${name}.png`) });
};
/** A second tab, once its page has loaded: a press or a setting changed before that would be missed. */
async function openTab(url?: string): Promise<Page> {
  const tab = await ctx.openTab(url);
  await expect(tab.getByRole('button', { name: 'Orchestrator, ready' })).toBeVisible();
  return tab;
}
/** The `voice.*` commands a page sends from now on, in the order the server gets them. */
function voiceCommands(page: Page): string[] {
  const seen: string[] = [];
  page.on('request', (r) => {
    if (!r.url().endsWith('/_oide/invoke')) return;
    const { command, input } = r.postDataJSON() as { command: string; input?: { cancel?: boolean } };
    if (/^voice\.(open|audio|tap|close)$/.test(command)) seen.push(input?.cancel ? 'cancel' : command);
  });
  return seen;
}

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  repo = makeLineRepo('oide-e2e-web-voice-repo-');
  ctx = await launchWebApp(
    { OIDE_WEB_BROWSE_ROOT: repo, OIDE_WEB_START_PATH: repo, OIDE_E2E_STT: SAYS },
    { hosts: [PLAIN_HOST], browserArgs: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`, `--host-resolver-rules=MAP ${PLAIN_HOST} 127.0.0.1`] },
  );
  const opened = invoke('projects.open', {});
  await ctx.page.getByRole('button', { name: 'Select this folder' }).click();
  await ctx.page.getByRole('button', { name: 'Trust project' }).click();
  expect(await opened).toMatchObject({ trusted: true });
  await invoke('settings.update', { patch: { orchestrator: { enabled: true, presentation: 'background' } } });
  await invoke('orchestrator.start');
  await expect(ctx.page.getByRole('button', { name: 'Orchestrator, ready' })).toBeVisible({ timeout: 60_000 });
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('a request spoken while the button is held reaches the orchestrator once', async () => {
  const { page } = ctx;
  const sent = voiceCommands(page);
  await button(page).hover();
  await page.mouse.down();
  await expect(pill(page)).toContainText(SAYS, { timeout: 20_000 });
  await shot(page, 'listening');
  await page.mouse.up();
  await expect.poll(() => asked(page), { timeout: 30_000 }).toBe(1);
  await expect(pill(page)).toBeHidden({ timeout: 15_000 });
  expect(sent[0]).toBe('voice.open');
  expect(sent.at(-1)).toBe('voice.close');
  expect(new Set(sent.slice(1, -1))).toEqual(new Set(['voice.audio']));
});

test('the shortcut: held it sends, tapped it sends at the pause, and Esc drops what was said', async () => {
  const { page } = ctx;
  const before = await asked(page);
  await page.keyboard.down('Control');
  await page.keyboard.down('Space');
  await expect(pill(page)).toContainText(SAYS, { timeout: 20_000 });
  await page.keyboard.up('Space');
  await page.keyboard.up('Control');
  await expect.poll(() => asked(page), { timeout: 30_000 }).toBe(before + 1);

  await page.keyboard.press('Control+Space');
  await expect(pill(page)).toContainText('Listening…');
  await expect.poll(() => asked(page), { timeout: 30_000 }).toBe(before + 2);

  await page.keyboard.press('Control+Space');
  await expect(pill(page)).toContainText(SAYS, { timeout: 20_000 });
  await page.keyboard.press('Escape');
  await expect(pill(page)).toBeHidden();
  // A press that follows ends at its own pause, so a dropped one would have shown by then.
  await page.waitForTimeout(3_000);
  expect(await asked(page)).toBe(before + 2);
});

test('a tab closed while it listens sends nothing, and the microphone is free for the other one', async () => {
  const { page } = ctx;
  const before = await asked(page);
  const other = await openTab();
  await button(other).hover();
  await other.mouse.down();
  await expect(pill(other)).toContainText(SAYS, { timeout: 20_000 });
  await other.close();
  await page.waitForTimeout(3_000);
  expect(await asked(page)).toBe(before);
  await page.keyboard.press('Control+Space');
  await expect(pill(page)).toContainText('Listening…');
  await page.keyboard.press('Escape');
});

test('with the wake word on, only the tab used last listens', async () => {
  const { page } = ctx;
  const other = await openTab();
  /** Audio each tab sent in a second and a half. */
  const listening = async () => {
    const seen = [voiceCommands(page), voiceCommands(other)];
    await page.waitForTimeout(1_500);
    return seen.map((s) => s.filter((c) => c === 'voice.audio').length > 0);
  };
  await invoke('settings.update', { patch: { orchestrator: { wakeWord: true } } });
  // Going to a tab gives its page the focus.
  const goTo = (p: Page) => p.evaluate(() => window.dispatchEvent(new Event('focus')));
  await goTo(page);
  await expect.poll(listening, { timeout: 20_000 }).toEqual([true, false]);
  await goTo(other);
  await expect.poll(listening, { timeout: 20_000 }).toEqual([false, true]);
  await invoke('settings.update', { patch: { orchestrator: { wakeWord: false } } });
  await expect.poll(listening, { timeout: 20_000 }).toEqual([false, false]);
  await other.close();
});

test('on a plain HTTP address a press says that the microphone needs HTTPS, and so does Settings', async () => {
  const url = new URL(ctx.url);
  url.hostname = PLAIN_HOST;
  const plain = await openTab(url.href);
  const sent = voiceCommands(plain);
  await plain.keyboard.press('Control+Space');
  await expect(plain.getByRole('alert')).toContainText(VOICE_PRESS_LINES['mic-needs-https']);
  await shot(plain, 'needs-https');
  expect(sent).toEqual([]);

  await primaryNav(plain).getByRole('button', { name: 'Settings' }).click();
  await plain.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Orchestrator' }).click();
  await expect(plain.getByRole('note').filter({ hasText: VOICE_PRESS_LINES['mic-needs-https'] })).toBeVisible();
  await expect(plain.getByText(/this computer/)).toHaveCount(0);
  await plain.getByRole('switch', { name: 'Wake word' }).scrollIntoViewIfNeeded();
  await shot(plain, 'settings');

  // A cloud voice's key would cross the network in the clear.
  await plain.getByRole('radio', { name: /OpenAI Realtime/ }).click();
  await expect(plain.getByLabel('OpenAI Realtime API key')).toBeVisible();
  await expect(plain.getByRole('note').filter({ hasText: 'plain HTTP' })).toBeVisible();
  await expect(plain.getByText(/keychain/)).toHaveCount(0);
  await plain.getByRole('note').filter({ hasText: 'plain HTTP' }).scrollIntoViewIfNeeded();
  await shot(plain, 'key-plain-http');
  await plain.close();
});

test('a cloud voice without a key: the tab that asked says so, and the request still goes out', async () => {
  const { page } = ctx;
  const before = await asked(page);
  const other = await openTab();
  await invoke('settings.update', { patch: { orchestrator: { voiceMode: 'gemini-live' } } });
  const line = realtimeFallbackMessage('gemini-live', 'missing-key').toast;
  await button(page).hover();
  await page.mouse.down();
  await expect(page.getByText(line)).toBeVisible();
  await expect(pill(page)).toContainText(SAYS, { timeout: 20_000 });
  await shot(page, 'cloud-missing-key');
  await page.mouse.up();
  await expect.poll(() => asked(page), { timeout: 30_000 }).toBe(before + 1);
  await expect(other.getByText(line)).toHaveCount(0);
  await other.close();
  await invoke('settings.update', { patch: { orchestrator: { voiceMode: 'local' } } });
});

test('no page logged an error', () => {
  expect(ctx.consoleErrors).toEqual([]);
});
