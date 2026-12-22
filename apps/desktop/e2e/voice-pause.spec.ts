import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { KOKORO_MODEL, type VoiceOutEvent } from '@oide/protocol';
import { TtsModelStore } from '../src/main/voice/tts-model';
import { FAKE_CLAUDE, launchApp } from './app';

/**
 * Pausing notifications from the status bar bell silences the orchestrator (wiki voice-out.md › Stopping), with the
 * real Kokoro voice: speech stops at once, the reply is in the panel, and after Resume the next reply is spoken.
 * Then the same pause by asking the orchestrator (`notifications.pause` and `notifications.resume`): the bell follows.
 * Skipped unless `OIDE_TTS_MODEL_DIR` holds every file of `KOKORO_MODEL` (as voice-engine.spec.ts). The app is muted.
 */
const DIR = process.env.OIDE_TTS_MODEL_DIR;
const have = !!DIR && KOKORO_MODEL.files.every((f) => existsSync(join(DIR, f.name)));

type Oide = { invoke(command: string, input: unknown): Promise<unknown>; on(event: string, fn: (e: unknown) => void): () => void };
type Heard = { kind: VoiceOutEvent['kind']; reason?: string };

test('a pause from the bell stops the voice at once, and Resume brings it back', async () => {
  test.skip(!have, 'OIDE_TTS_MODEL_DIR does not hold the Kokoro model');
  test.setTimeout(240_000);
  const repo = mkdtempSync(join(tmpdir(), 'oide-e2e-voice-pause-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), '# Bike shop\n');
  git('add', '-A');
  git('-c', 'user.name=oIDE E2E', '-c', 'user.email=e2e@oide.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
  const { app, page, userData, close } = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo });
  try {
    const win = await app.browserWindow(page);
    await win.evaluate((w) => {
      w.webContents.setAudioMuted(true);
      w.setContentSize(1440, 900);
    });
    // A copy in this run's own user data: the helper writes the derived lexicon next to the model.
    const { dir } = new TtsModelStore({ dir: join(userData, 'voice', 'tts'), emit: () => undefined }).paths();
    mkdirSync(dir, { recursive: true });
    for (const f of KOKORO_MODEL.files) copyFileSync(join(DIR!, f.name), join(dir, f.name));

    await page.evaluate(() => {
      const w = window as unknown as { oide: Oide; heard: Heard[] };
      w.heard = [];
      w.oide.on('voiceOut.event', (e) => {
        const { kind, reason } = e as Heard;
        w.heard.push(reason ? { kind, reason } : { kind });
      });
    });
    const heard = () => page.evaluate(() => (window as unknown as { heard: Heard[] }).heard);
    const count = async (kind: Heard['kind']) => (await heard()).filter((e) => e.kind === kind).length;
    const invoke = (command: string, input: unknown) => page.evaluate(([c, i]) => (window as unknown as { oide: Oide }).oide.invoke(c as string, i), [command, input] as const);
    await invoke('projects.open', { path: repo });
    await invoke('settings.update', { patch: { orchestrator: { enabled: true } } });

    await page.getByRole('button', { name: /^Orchestrator, / }).click();
    const panel = page.getByRole('dialog', { name: 'Orchestrator' }).or(page.getByRole('complementary', { name: 'Orchestrator' }));
    // Pinned: a floating panel closes on the click on the bell.
    await panel.getByRole('button', { name: /^Pin/ }).click();
    const replies = panel.getByRole('list', { name: 'Orchestrator transcript' }).getByRole('listitem').filter({ hasText: /^Orchestrator: / });
    const ask = async (text: string) => {
      const box = panel.getByRole('textbox', { name: 'Message the orchestrator' });
      await box.fill(text);
      await box.press('Enter');
      await expect(replies.filter({ hasText: `You said: ${text}` })).toBeVisible({ timeout: 60_000 });
    };
    const speaking = page.getByRole('status', { name: 'The orchestrator is speaking' });
    const shot = async (name: string) => {
      if (process.env.OIDE_E2E_SHOTS) await page.screenshot({ path: join(process.env.OIDE_E2E_SHOTS, `${name}.png`) });
    };

    await ask('Tell me slowly about every design, board and agent in this bike shop');
    await expect(speaking).toBeVisible({ timeout: 60_000 });
    await shot('voice-speaking');
    await page.getByRole('button', { name: 'Notifications', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Pause notifications for 1 hour' }).click();
    await expect(speaking).toBeHidden({ timeout: 2_000 });
    expect((await heard()).at(-1)).toEqual({ kind: 'stop', reason: 'paused' });
    await expect(replies.filter({ hasText: 'every design, board and agent in this bike shop' })).toBeVisible();
    await shot('voice-paused');

    // During the pause a reply is only shown.
    const before = await count('audio');
    await ask('Are the checks green');
    await page.waitForTimeout(5_000);
    expect(await count('audio')).toBe(before);

    await page.getByRole('button', { name: /^Notifications paused until/ }).click();
    await page.getByRole('menuitem', { name: 'Resume notifications' }).click();
    await ask('And now');
    await expect.poll(() => count('audio'), { timeout: 60_000 }).toBeGreaterThan(before);
    await expect(speaking).toBeHidden({ timeout: 60_000 });

    // Asked in words: the bell shows the pause and its end, and the reply to it is only shown.
    const run = async (words: string, command: string, input?: unknown) => {
      const text = `${words} [fake-scenario:oide-invoke]\nfake-invoke: ${JSON.stringify({ command, input })}`;
      await invoke('orchestrator.send', { text, source: 'text' });
      await expect(replies.filter({ hasText: `Done. ${command}: ok` })).toBeVisible({ timeout: 60_000 });
    };
    const spoken = await count('audio');
    const asked = Date.now();
    await run('Pause notifications for an hour.', 'notifications.pause', { minutes: 60 });
    const bell = page.getByRole('button', { name: /^Notifications paused until/ });
    await expect(bell).toBeVisible();
    const { agents } = (await invoke('settings.get', undefined)) as { agents: { notifications: { snoozedUntil: number } } };
    expect(Math.abs(agents.notifications.snoozedUntil - (asked + 3_600_000))).toBeLessThan(60_000);
    await page.waitForTimeout(5_000);
    expect(await count('audio')).toBe(spoken);
    await shot('voice-asked-pause');

    await run('Resume notifications.', 'notifications.resume');
    await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
    await expect.poll(() => count('audio'), { timeout: 60_000 }).toBeGreaterThan(spoken);
    await shot('voice-asked-resume');
  } finally {
    await close();
    await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
});
