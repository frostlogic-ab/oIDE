import { mkdirSync, truncateSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { KOKORO_MODEL } from '@oide/protocol';
import { TtsModelStore } from '../src/main/voice/tts-model';
import { invoker } from './autopilot-setup';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Setup's Voice step once voice is ready (wiki setup.md › Trying it), in a real browser on the built web server, on a
 * profile without a project. `OIDE_E2E_SETUP` opens the page on that step. Chromium's fake microphone
 * plays a recorded request, `OIDE_E2E_STT` stands in for the speech model, and the fake CLI answers.
 */

const WAV = resolve(import.meta.dirname, '../src/main/voice/fixtures/create-a-design.wav');
const SAYS = 'What can you do for me?';

let ctx: LaunchedWebApp;

const card = (page: Page) => page.getByRole('region', { name: 'Try it' });
const circle = (page: Page) => page.getByRole('button', { name: 'Hold to talk to the orchestrator' });
const shot = async (page: Page, name: string) => {
  if (process.env.OIDE_E2E_SHOTS) await page.screenshot({ path: join(process.env.OIDE_E2E_SHOTS, `setup-voice-${name}.png`) });
};

test.describe.configure({ mode: 'serial', timeout: 120_000 });

test.beforeAll(async () => {
  ctx = await launchWebApp({ OIDE_E2E_SETUP: 'voice', OIDE_E2E_STT: SAYS }, { browserArgs: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`] });
  // The voice model counts as here when its files have their size: empty ones, as nothing is spoken in this spec.
  const { dir } = new TtsModelStore({ dir: join(ctx.userData, 'voice', 'tts'), emit: () => undefined }).paths();
  mkdirSync(dir, { recursive: true });
  for (const f of KOKORO_MODEL.files) {
    writeFileSync(join(dir, f.name), '');
    truncateSync(join(dir, f.name), f.bytes);
  }
  const invoke = invoker(ctx.page);
  await invoke('settings.update', { patch: { orchestrator: { enabled: true, speakReplies: false, presentation: 'background' } } });
  await invoke('orchestrator.start', undefined);
  await ctx.page.reload();
  await expect(card(ctx.page)).toBeVisible({ timeout: 60_000 });
});

test.afterAll(async () => {
  await ctx?.close();
});

test('held by pointer it hears the person, and the answer proves the sign-in', async () => {
  const { page } = ctx;
  expect(await invoker(page)('projects.list', undefined)).toEqual([]);
  await expect(card(page)).toContainText('Hold Ctrl Space and talk');
  await shot(page, 'ready');
  await circle(page).hover();
  await page.mouse.down();
  await expect(card(page)).toContainText('Listening…');
  await expect(card(page)).toContainText(`You: ${SAYS}`, { timeout: 20_000 });
  await expect(page.getByRole('status', { name: 'Voice', exact: true })).toHaveCount(0);
  await shot(page, 'listening');
  await page.mouse.up();
  await expect(card(page).locator('[data-reply]')).toContainText('Hello from fake-claude', { timeout: 30_000 });
  await expect(page.getByText('Claude Code is signed in: the orchestrator just ran on it.')).toBeVisible();
  // Longer than the pill keeps it.
  await page.waitForTimeout(3_000);
  await expect(card(page)).toContainText(`You: ${SAYS}`);
  await expect(card(page)).toContainText('Hold Ctrl Space and talk');
  await shot(page, 'tried');
});

test('held with Space it listens until the key is up', async () => {
  const { page } = ctx;
  await circle(page).focus();
  await page.keyboard.down('Space');
  await expect(card(page)).toContainText('Listening…');
  await expect(card(page)).toContainText(`You: ${SAYS}`, { timeout: 20_000 });
  await page.keyboard.up('Space');
  await expect(card(page)).not.toContainText('Listening…');
  await expect(card(page).locator('[data-reply]')).toBeVisible({ timeout: 30_000 });
});

test('going on while it is sent, the pill stands above the bar; without a bar it is where it always was', async () => {
  const { page } = ctx;
  const pill = page.getByRole('status', { name: 'Voice', exact: true });
  await circle(page).hover();
  await page.mouse.down();
  await expect(card(page)).toContainText(`You: ${SAYS}`, { timeout: 20_000 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(pill).toContainText(`Sent: ${SAYS}`);
  // In one go: the pill goes away by itself.
  const at = await page.evaluate(() => {
    const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)!;
    // The bar's box: the row of Back and Continue (or Skip this step), and the line above it.
    const bar = button('Back').parentElement!.parentElement!.getBoundingClientRect();
    const said = [...document.querySelectorAll('[role="status"][aria-label="Voice"]')][0]!.getBoundingClientRect();
    return { pillTop: said.top, pillBottom: said.bottom, barTop: bar.top, barHeight: bar.height };
  });
  await shot(page, 'sent-above-the-bar');
  expect(at.barHeight).toBeGreaterThan(40);
  expect(at.pillTop).toBeGreaterThan(0);
  expect(at.pillBottom).toBeLessThanOrEqual(at.barTop);

  await page.getByRole('button', { name: 'Skip setup' }).click();
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
  await page.keyboard.down('Control');
  await page.keyboard.down('Space');
  await expect(pill).toContainText('Listening…');
  const box = (await pill.locator('xpath=..').boundingBox())!;
  await shot(page, 'no-bar');
  expect(page.viewportSize()!.height - (box.y + box.height)).toBeCloseTo(38, 0);
  await page.keyboard.press('Escape');
  await page.keyboard.up('Space');
  await page.keyboard.up('Control');
  await expect(pill).toHaveCount(0);

  await page.reload();
  await expect(card(page)).toBeVisible({ timeout: 60_000 });
});

test('a refused microphone has both ways on', async () => {
  const { page } = ctx;
  await page.evaluate(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    let asked = 0;
    navigator.mediaDevices.getUserMedia = (c) => (asked++ < 2 ? Promise.reject(new DOMException('Permission denied', 'NotAllowedError')) : real(c));
  });
  const note = page.getByRole('alert').filter({ hasText: 'oIDE may not use the microphone.' });
  await circle(page).hover();
  await page.mouse.down();
  await expect(note).toBeVisible();
  await page.mouse.up();
  await shot(page, 'refused');
  // Refused again, then allowed.
  await note.getByRole('button', { name: 'Try again' }).click();
  await expect(note).toBeVisible();
  await note.getByRole('button', { name: 'Try again' }).click();
  await expect(card(page)).toContainText('Listening…');
  await page.keyboard.press('Escape');
  await expect(card(page)).toContainText('Hold Ctrl Space and talk');

  // Held past the refusal, Enter repeats on Try again, which has the focus now: it is not pressed.
  await page.evaluate(() => {
    const w = window as unknown as { asked: number };
    w.asked = 0;
    navigator.mediaDevices.getUserMedia = () => (w.asked++, Promise.reject(new DOMException('Permission denied', 'NotAllowedError')));
  });
  await circle(page).focus();
  await page.keyboard.down('Enter');
  await expect(note.getByRole('button', { name: 'Try again' })).toBeFocused();
  for (let i = 0; i < 5; i++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(await page.evaluate(() => (window as unknown as { asked: number }).asked)).toBe(1);
  await note.getByRole('button', { name: 'Type for now' }).click();
  await expect(page.getByRole('radio', { name: 'I’d rather type' })).toBeChecked();
  expect(ctx.consoleErrors).toEqual([]);
});
