import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { realtimeFallbackMessage, VOICE_PRESS_LINES, VOICE_PRESS_LINES_WEB } from '@oide/protocol';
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
/** The requests in the conversation so far (oIDE may put what happened meanwhile before the words). */
const asked = async (page: Page) => {
  const { events } = (await invoker(page)('orchestrator.thread', { limit: 200 })) as { events: Array<{ type: string; text?: string }> };
  return events.filter((e) => e.type === 'user-text' && e.text?.endsWith(SAYS)).length;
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

test.describe('on a phone (390 × 844, touch)', () => {
  let phone: BrowserContext;

  /** Opens the page as a phone does. */
  async function openPhone(url = ctx.url): Promise<Page> {
    const page = await phone.newPage();
    page.on('console', (m) => {
      if (m.type() === 'error') ctx.consoleErrors.push(`${m.text()} (${m.location().url})`);
    });
    page.on('pageerror', (err) => ctx.consoleErrors.push(String(err)));
    await Promise.all([page.waitForResponse((r) => r.url().includes('/_oide/events')), page.goto(url)]);
    await expect(page.getByRole('button', { name: 'Orchestrator, ready' })).toBeVisible();
    return page;
  }
  const header = (page: Page) => page.locator('header').first();
  const mic = (page: Page) => header(page).getByRole('button', { name: 'Talk to the orchestrator' });
  const stop = (page: Page) => header(page).getByRole('button', { name: 'Stop and send' });
  const send = (page: Page) => page.getByRole('button', { name: 'Send', exact: true });
  const cancel = (page: Page) => page.getByRole('button', { name: 'Cancel', exact: true });
  /** Whether a pause sends a tapped request, or only a press: then the test decides when it ends. */
  const tapSend = (value: 'pause' | 'press') => invoke('settings.update', { patch: { orchestrator: { tapSend: value } } });
  /** Taps the microphone and waits for the recorded words, so that there is something to send or drop. */
  async function talk(page: Page): Promise<void> {
    await mic(page).tap();
    await expect(stop(page)).toBeVisible();
    await expect(pill(page)).toContainText(SAYS, { timeout: 20_000 });
  }
  /** A dropped request would have shown by now. */
  async function expectAsked(page: Page, count: number): Promise<void> {
    await page.waitForTimeout(2_500);
    expect(await asked(page)).toBe(count);
  }
  /** What the page did with the microphone, and a hold on its next answer. */
  type Mic = { live(): number; hold(): void; answer(): void; refuse(): void };
  const micOf = (page: Page, what: keyof Mic) => page.evaluate((w) => (window as unknown as { mic: Mic }).mic[w]() ?? 0, what);

  test.beforeAll(async () => {
    phone = await ctx.page.context().browser()!.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
    await phone.addInitScript(() => {
      // Plain HTTP: there is nothing to watch.
      if (!navigator.mediaDevices) return;
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      const tracks: MediaStreamTrack[] = [];
      let answer: (() => void) | undefined;
      let held: Promise<void> | undefined;
      let refused = false;
      navigator.mediaDevices.getUserMedia = async (c) => {
        if (refused) throw new DOMException('Permission denied', 'NotAllowedError');
        await held;
        const stream = await open(c);
        tracks.push(...stream.getTracks());
        return stream;
      };
      Object.assign(window, {
        mic: {
          live: () => tracks.filter((t) => t.readyState === 'live').length,
          hold: () => void (held = new Promise((done) => (answer = done))),
          answer: () => {
            held = undefined;
            answer?.();
          },
          refuse: () => void (refused = true),
        },
      });
    });
    // No offer to download the voice for its replies, which would lie over the chat.
    await invoke('settings.update', { patch: { orchestrator: { speakReplies: false } } });
    const project = ((await invoke('projects.list')) as Array<{ id: string }>)[0]!;
    await invoke('agents.spawn', { projectId: project.id, title: 'Phone helper', goal: 'Say hi', mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } } });
  });
  test.afterAll(async () => {
    await tapSend('pause');
    await phone?.close();
  });

  test('the microphone button is in view on every screen, big enough for a finger', async () => {
    const page = await openPhone();
    await shot(page, 'phone-ready');
    const rail = primaryNav(page);
    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      for (const name of ['Agents', 'Focus', 'Files', 'Source control', 'Settings', 'Autopilot', 'Artifacts', 'Extension marketplace']) {
        if (name === 'Focus') await page.getByRole('button', { name: /^Phone helper: / }).tap();
        else await rail.getByRole('button', { name, exact: true }).tap();
        await expect(page.locator(`[data-screen="${{ Agents: 'wall', 'Extension marketplace': 'marketplace' }[name] ?? name.toLowerCase().replace(' ', '-')}"]`)).toBeVisible();
        const at = `${name} at ${width}`;
        const box = (await mic(page).boundingBox())!;
        expect(box.width, at).toBeGreaterThanOrEqual(44);
        expect(box.height, at).toBeGreaterThanOrEqual(44);
        expect(box.x, at).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, at).toBeLessThanOrEqual(width);
        // Nothing lies over it, from its left edge to its right one.
        expect(await mic(page).evaluate((el) => [3, 22, 41].every((x) => el.contains(document.elementFromPoint(el.getBoundingClientRect().left + x, 22)))), at).toBe(true);
        await shot(page, `phone-${width}-${name.toLowerCase().replace(' ', '-')}`);
      }
    }
    await page.close();
  });

  test('a tap listens and the pause sends, once', async () => {
    const page = await openPhone();
    const before = await asked(page);
    const sent = voiceCommands(page);
    await mic(page).tap();
    await expect(stop(page)).toBeVisible();
    await expect(pill(page)).toContainText('Listening…');
    expect(await pill(page).locator('..').innerText()).not.toMatch(/Esc|Ctrl/);
    await shot(page, 'phone-listening');
    await expect.poll(() => asked(page), { timeout: 30_000 }).toBe(before + 1);
    await expect(mic(page)).toBeVisible();
    await expectAsked(page, before + 1);
    expect(await micOf(page, 'live')).toBe(0);
    expect(sent.filter((c) => c === 'voice.open')).toHaveLength(1);
    await page.close();
  });

  test('a tap and Send, and a tap on the same button again, each send once', async () => {
    const page = await openPhone();
    await tapSend('press');
    const before = await asked(page);
    await talk(page);
    await shot(page, 'phone-heard');
    await send(page).tap();
    await expect(mic(page)).toBeVisible();
    await expect.poll(() => asked(page), { timeout: 30_000 }).toBe(before + 1);
    await talk(page);
    await stop(page).tap();
    await expect(mic(page)).toBeVisible();
    await expect.poll(() => asked(page), { timeout: 30_000 }).toBe(before + 2);
    await expectAsked(page, before + 2);
    expect(await micOf(page, 'live')).toBe(0);
    await page.close();
  });

  test('Cancel sends nothing, also while the microphone is still opening', async () => {
    const page = await openPhone();
    await tapSend('press');
    const before = await asked(page);
    await talk(page);
    await cancel(page).tap();
    await expect(pill(page)).toBeHidden();
    await expect.poll(() => micOf(page, 'live')).toBe(0);

    const sent = voiceCommands(page);
    await micOf(page, 'hold');
    await mic(page).tap();
    await expect(pill(page)).toContainText('Opening the microphone…');
    await shot(page, 'phone-opening');
    await cancel(page).tap();
    await expect(pill(page)).toBeHidden();
    await micOf(page, 'answer');
    await expectAsked(page, before);
    expect(await micOf(page, 'live')).toBe(0);
    expect(sent).toEqual([]);
    await page.close();
  });

  test('leaving the page while it listens closes the microphone, sends nothing and says so', async () => {
    const page = await openPhone();
    await tapSend('press');
    const before = await asked(page);
    /** Another app comes in front, and the page again. */
    const show = (state: 'hidden' | 'visible') =>
      page.evaluate((s) => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
        document.dispatchEvent(new Event('visibilitychange'));
      }, state);
    await talk(page);
    await show('hidden');
    expect(await micOf(page, 'live')).toBe(0);
    await expectAsked(page, before);
    await show('visible');
    await expect(page.getByRole('alert')).toContainText('oIDE stopped listening when you left the page, so what you said was not sent.');
    await expect(mic(page)).toBeVisible();
    await shot(page, 'phone-left');
    await page.close();
  });

  test("the chat's message row has the button too, and a refused permission has its own line", async () => {
    const page = await openPhone();
    await tapSend('press');
    const before = await asked(page);
    await button(page).tap();
    const chat = page.getByRole('dialog', { name: 'Orchestrator' });
    const inChat = chat.getByRole('button', { name: 'Talk to the orchestrator' });
    await expect(inChat).toBeInViewport({ ratio: 1 });
    await shot(page, 'phone-chat');
    await inChat.tap();
    await expect(pill(page)).toContainText(SAYS, { timeout: 20_000 });
    await shot(page, 'phone-chat-listening');
    await chat.getByRole('button', { name: 'Stop and send' }).tap();
    await expect.poll(() => asked(page), { timeout: 30_000 }).toBe(before + 1);

    await micOf(page, 'refuse');
    await inChat.tap();
    await expect(page.getByRole('alert')).toContainText(VOICE_PRESS_LINES_WEB['mic-blocked']!);
    await shot(page, 'phone-blocked');
    await page.close();
  });

  test('on a plain HTTP address a tap says that it needs an https:// address, and opens no session', async () => {
    const url = new URL(ctx.url);
    url.hostname = PLAIN_HOST;
    const page = await openPhone(url.href);
    const sent = voiceCommands(page);
    await mic(page).tap();
    await expect(page.getByRole('alert')).toContainText(VOICE_PRESS_LINES['mic-needs-https']);
    await expect(page.getByRole('alert')).toContainText('https://');
    await expect(mic(page)).toBeVisible();
    await shot(page, 'phone-needs-https');
    await page.waitForTimeout(1_000);
    expect(sent).toEqual([]);
    await page.close();
  });

  test('with the orchestrator off, the line leads to its settings', async () => {
    const page = await openPhone();
    await invoke('settings.update', { patch: { orchestrator: { enabled: false } } });
    await mic(page).tap();
    await expect(page.getByRole('alert')).toContainText(VOICE_PRESS_LINES.off);
    await shot(page, 'phone-off');
    await page.getByRole('alert').getByRole('button', { name: 'Open Settings' }).tap();
    await expect(page.getByRole('radio', { name: /OpenAI Realtime/ })).toBeVisible();
    await expect(page.getByRole('alert')).toBeHidden();
    await invoke('settings.update', { patch: { orchestrator: { enabled: true } } });
    await page.close();
  });
});

test('no page logged an error', () => {
  expect(ctx.consoleErrors).toEqual([]);
});
