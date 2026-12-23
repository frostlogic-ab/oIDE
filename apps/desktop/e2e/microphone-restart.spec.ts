import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp } from './app';

/**
 * The microphone picked in Settings › Orchestrator is still the chosen one after a restart on the same user data, and
 * push to talk opens it (wiki voice-in.md › Which microphone). Chromium's fake audio devices stand in for real ones;
 * `OIDE_E2E_STT` stands in for the speech model.
 */
const ARGS = ['--use-fake-device-for-media-stream'];

type Oide = { invoke(command: string, input: unknown): Promise<unknown> };
const invoke = (page: Page, command: string, input: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: Oide }).oide.invoke(c as string, i), [command, input] as const);

const row = (page: Page) => page.getByRole('combobox', { name: 'Microphone', exact: true });
const shown = (page: Page) => row(page).evaluate((el) => (el as HTMLSelectElement).selectedOptions[0]?.textContent);

async function openSettings(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Orchestrator', exact: true }).click();
  await expect(row(page)).toBeVisible();
}

test('the chosen microphone is still chosen after a restart, and push to talk uses it', async () => {
  test.setTimeout(120_000);
  const userData = mkdtempSync(join(tmpdir(), 'oide-e2e-mic-'));
  const env = { OIDE_E2E_STT: 'Create a design for this brief.' };
  const stored = async (page: Page) => ((await invoke(page, 'settings.get', undefined)) as { orchestrator: { microphoneId?: string; microphoneLabel?: string } }).orchestrator;
  try {
    const first = await launchApp(env, { userData, args: ARGS });
    let picked: { microphoneId?: string; microphoneLabel?: string };
    try {
      await openSettings(first.page);
      await row(first.page).selectOption({ label: 'Fake Audio Input 2' });
      await expect.poll(async () => (await stored(first.page)).microphoneLabel).toBe('Fake Audio Input 2');
      picked = await stored(first.page);
      expect(picked.microphoneId).toBeTruthy();
      await invoke(first.page, 'settings.update', { patch: { orchestrator: { enabled: true } } });
    } finally {
      await first.close();
    }

    const second = await launchApp(env, { userData, args: ARGS });
    const { page } = second;
    try {
      expect(await stored(page)).toMatchObject({ microphoneId: picked.microphoneId, microphoneLabel: 'Fake Audio Input 2' });
      await openSettings(page);
      await expect.poll(() => shown(page)).toBe('Fake Audio Input 2');
      await expect(page.getByText('(not connected)')).toHaveCount(0);

      // What push to talk opens.
      await page.evaluate(() => {
        const w = window as unknown as { opened: string[] };
        w.opened = [];
        const md = navigator.mediaDevices;
        const real = md.getUserMedia.bind(md);
        md.getUserMedia = async (c) => {
          const stream = await real(c);
          w.opened.push(stream.getAudioTracks()[0]!.label);
          return stream;
        };
      });
      await page.keyboard.down('Control');
      await page.keyboard.down('Space');
      await expect(page.getByRole('status', { name: 'Voice' })).toContainText('Listening…');
      expect(await page.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual(['Fake Audio Input 2']);
      await expect(page.getByText(/isn't connected/)).toHaveCount(0);
      if (process.env.OIDE_E2E_SHOTS) await page.screenshot({ path: join(process.env.OIDE_E2E_SHOTS, 'microphone-restart.png') });
      await page.keyboard.press('Escape');
      await page.keyboard.up('Space');
      await page.keyboard.up('Control');

      // A saved microphone that is not connected: both are named, and the choice stays.
      const gone = { microphoneId: 'not-connected', microphoneLabel: 'USB microphone' };
      await invoke(page, 'settings.update', { patch: { orchestrator: gone } });
      await expect.poll(() => shown(page)).toBe('USB microphone (not connected)');
      if (process.env.OIDE_E2E_SHOTS) {
        await row(page).scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(process.env.OIDE_E2E_SHOTS, 'microphone-settings.png') });
      }
      await page.keyboard.down('Control');
      await page.keyboard.down('Space');
      const pill = page.getByRole('status', { name: 'Voice' });
      await expect(pill).toContainText(/USB microphone isn't connected\. Listening with Fake .+ instead\./);
      await expect(pill).toContainText('Listening…');
      if (process.env.OIDE_E2E_SHOTS) await page.screenshot({ path: join(process.env.OIDE_E2E_SHOTS, 'microphone-missing.png') });
      await page.keyboard.press('Escape');
      await page.keyboard.up('Space');
      await page.keyboard.up('Control');
      expect(await stored(page)).toMatchObject(gone);
    } finally {
      await second.close();
    }
  } finally {
    await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
});
