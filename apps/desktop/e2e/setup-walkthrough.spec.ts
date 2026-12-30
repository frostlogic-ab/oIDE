import { mkdirSync, mkdtempSync, truncateSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { KOKORO_MODEL } from '@oide/protocol';
import { TtsModelStore } from '../src/main/voice/tts-model';
import { CODEX_REPLAY, FAKE_CLAUDE, launchApp } from './app';
import { gitIn, primaryNav } from './autopilot-setup';
import { goToScreen, hardToTap, outOfReach, smallFields } from './phone';
import { focusFault, unnamed, unreadable } from './readable';
import { clearToasts } from './walkthrough-data';
import { launchWebApp } from './web-app';

/**
 * First-run setup from a fresh profile to Autopilot, as a new person goes through it (wiki setup.md): the six steps, a
 * project and its five parts, Autopilot on, and its readiness panel. Once in the desktop app with the keyboard only, once in
 * the web app on a phone by touch. Each `look` keeps a picture in `test-results/setup/<size>` to hold beside the design, and
 * fails on a control without a name, text under 4.5:1 and, on a phone, what a finger cannot reach.
 */

const WAV = resolve(import.meta.dirname, '../src/main/voice/fixtures/create-a-design.wav');
const SAYS = 'What can you do for me?';
const PASSPHRASE = 'correct horse battery staple';
const SHOP = 'acme-shop';
const MICROPHONE = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${WAV}`];
const OUT = resolve(import.meta.dirname, '../test-results/setup');

/** What the person does with, a keyboard or a finger. */
interface Hand {
  press(control: Locator): Promise<void>;
  /** Picks a radio button. */
  pick(radio: Locator): Promise<void>;
  type(field: Locator, text: string): Promise<void>;
  /** Talks to the circle until `heard`. */
  talk(circle: Locator, heard: () => Promise<void>): Promise<void>;
}

interface Walk {
  page: Page;
  hand: Hand;
  phone: boolean;
  /** Folder of oIDE's own data. */
  userData: string;
}

/** A repository as a new person has one: a lockfile and four scripts, and nothing of oIDE. */
function makeShop(dir: string): string {
  const repo = join(dir, SHOP);
  mkdirSync(repo, { recursive: true });
  const git = gitIn(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: SHOP, scripts: { typecheck: 'tsc --noEmit', lint: 'eslint .', test: 'vitest run', build: 'vite build' } }, null, 2));
  writeFileSync(join(repo, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  return repo;
}

/** The voice model counts as here when its files have their size: empty ones, as downloading it needs the network. */
function putVoiceModel(userData: string): void {
  const { dir } = new TtsModelStore({ dir: join(userData, 'voice', 'tts'), emit: () => undefined }).paths();
  mkdirSync(dir, { recursive: true });
  for (const f of KOKORO_MODEL.files) {
    writeFileSync(join(dir, f.name), '');
    truncateSync(join(dir, f.name), f.bytes);
  }
}

/** Only the keyboard: Tab to the control, as far as it takes, then its key. Every stop on the way has a visible focus. */
function keyboard(page: Page): Hand {
  const focused = (control: Locator) => control.evaluate((el) => el === document.activeElement);
  const tabTo = async (control: Locator) => {
    await expect(control).toBeVisible();
    const box = await control.boundingBox();
    for (let i = 0; i < 150; i++) {
      if (await focused(control)) return;
      await page.keyboard.press('Tab');
      expect.soft(await focusFault(page), `Tab ${i + 1} on the way to ${control}`).toBe('');
    }
    throw new Error(`Tab does not reach ${control} (${JSON.stringify(box)})`);
  };
  return {
    press: async (control) => {
      await tabTo(control);
      await page.keyboard.press((await control.evaluate((el) => el.matches('input, [role="switch"]'))) ? 'Space' : 'Enter');
    },
    pick: async (radio) => {
      const group = page.locator(`input[name="${await radio.getAttribute('name')}"]`);
      const [count, to] = [await group.count(), await radio.evaluate((el: HTMLInputElement) => [...document.getElementsByName(el.name)].indexOf(el))];
      const checked = await group.evaluateAll((all) => all.findIndex((r) => (r as HTMLInputElement).checked));
      if (checked === to) return;
      // Tab stops at the checked one, or at the first; the arrows pick the next, the shorter way round.
      await tabTo(group.nth(Math.max(0, checked)));
      if (checked < 0) await page.keyboard.press('Space');
      const from = Math.max(0, checked);
      const down = (to - from + count) % count;
      for (let i = 0; i < Math.min(down, count - down); i++) await page.keyboard.press(down <= count - down ? 'ArrowDown' : 'ArrowUp');
    },
    type: async (field, text) => {
      await tabTo(field);
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type(text);
    },
    talk: async (circle, heard) => {
      await tabTo(circle);
      await page.keyboard.down('Space');
      await heard();
      await page.keyboard.up('Space');
    },
  };
}

const finger: Hand = {
  press: (control) => control.tap(),
  // The whole card is its label.
  pick: (radio) => radio.locator('xpath=ancestor::label[1]').tap(),
  type: async (field, text) => {
    await field.tap();
    await field.fill(text);
  },
  talk: async (circle, heard) => {
    await circle.tap();
    await heard();
    await circle.tap();
  },
};

/** A picture, and what is wrong with the screen. `scope`: what lies on top of it. */
async function look({ page, phone }: Walk, name: string, scope: Locator = page.locator('body')): Promise<void> {
  // What fades or slides in has come to rest, and no message lies over the page.
  await clearToasts(page);
  await page.waitForTimeout(300);
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => undefined))));
  const dir = join(OUT, phone ? 'phone' : 'desktop');
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}.png`) });
  // The rest of a page longer than the window.
  const long = page.getByRole('main').locator('.overflow-y-auto').first();
  if ((await long.count()) && (await long.evaluate((el) => el.scrollHeight > el.clientHeight + 20))) {
    const was = await long.evaluate((el) => el.scrollTop);
    for (let i = 1; i < 5; i++) {
      const more = await long.evaluate((el, at) => {
        el.scrollTop = at * (el.clientHeight - 40);
        return el.scrollTop > (at - 1) * (el.clientHeight - 40) + 20;
      }, i);
      if (!more) break;
      await page.screenshot({ path: join(dir, `${name}-p${i + 1}.png`) });
    }
    await long.evaluate((el, top) => (el.scrollTop = top), was);
  }
  const faults = [...(await unnamed(scope)).map((f) => `no name: ${f}`), ...(await unreadable(scope))];
  if (phone) faults.push(...(await outOfReach(scope)), ...(await smallFields(scope)), ...(await hardToTap(scope)));
  expect.soft(faults, `${phone ? 'phone' : 'desktop'} ${name}`).toEqual([]);
}

/** A computer without a keychain (a server that runs the tests) says so, a moment after the window opens and over the page. Others never see it. */
async function dismissKeychainMessage(page: Page): Promise<void> {
  await page.evaluate(() => {
    const dismiss = () => document.querySelectorAll<HTMLElement>('button[aria-label^="Dismiss: Secure storage"]').forEach((b) => b.click());
    dismiss();
    new MutationObserver(dismiss).observe(document.body, { childList: true, subtree: true });
  });
}

async function walk(w: Walk): Promise<void> {
  const { page, hand, phone } = w;
  const button = (name: string | RegExp, scope: Page | Locator = page) => scope.getByRole('button', { name, exact: typeof name === 'string' });
  const heading = (name: string) => page.getByRole('heading', { name, exact: true });
  /** A step opens with the focus on its heading, for the keyboard and a screen reader. */
  const opened = async (name: string) => {
    await expect(heading(name)).toBeVisible();
    await expect(heading(name)).toBeFocused();
  };
  const goOn = () => hand.press(button('Continue'));
  const dialog = () => page.getByRole('dialog').last();
  const settingsSetup = async () => {
    if (phone) await goToScreen(page, 'Settings');
    else await hand.press(button(/^Settings/, primaryNav(page)));
    const section = button('Setup', page.getByRole('navigation', { name: 'Settings' }));
    await expect(section).toBeVisible();
    await hand.press(section);
    await expect(heading('Setup')).toBeVisible();
  };

  // 1. How you work: the first screen of a fresh profile.
  page.setDefaultTimeout(15_000);
  await opened('How do you want to work?');
  await dismissKeychainMessage(page);
  await look(w, '1-how');
  await hand.press(page.getByRole('checkbox', { name: 'Claude' }));
  await hand.press(page.getByRole('checkbox', { name: 'ChatGPT' }));
  await hand.pick(page.getByRole('radio', { name: 'No', exact: true }));
  await hand.pick(page.getByRole('radio', { name: 'On their own, from a board' }));
  await hand.pick(page.getByRole('radio', { name: 'Pull request' }));
  await hand.pick(page.getByRole('radio', { name: 'A balance' }));
  await look(w, '1-how-answered');
  await goOn();

  // 2. Agents.
  await opened('Add your agents');
  await expect(page.getByText('Claude Code CLI found, sign-in not checked')).toBeVisible({ timeout: 30_000 });
  await look(w, '2-agents');
  await goOn();

  // 3. Voice: typing first, which switches the orchestrator on; then the voice, once its model is here.
  await opened('Talk to oIDE');
  await expect(button(/^Set up voice \(/)).toBeVisible();
  await look(w, '3-voice');
  await hand.pick(page.getByRole('radio', { name: 'I’d rather type' }));
  await expect(button('Continue')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('group', { name: 'Orchestrator' })).toContainText('On', { timeout: 30_000 });
  await look(w, '3-voice-type');
  putVoiceModel(w.userData);
  await hand.press(button('Back'));
  await opened('Add your agents');
  await goOn();
  await opened('Talk to oIDE');
  await hand.pick(page.getByRole('radio', { name: /^On (this computer|the server)$/ }));
  const card = page.getByRole('region', { name: 'Try it' });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await look(w, '3-voice-ready');
  await hand.talk(card.getByRole('button', { name: /talk to the orchestrator|Stop and send/ }), async () => {
    await expect(card).toContainText('Listening…', { timeout: 20_000 });
    await expect(card).toContainText(SAYS, { timeout: 20_000 });
  });
  await expect(card.locator('[data-reply]')).toContainText('Hello from fake-claude', { timeout: 30_000 });
  await look(w, '3-voice-tried');
  await goOn();

  // 4. Suggested settings, all at once.
  await opened('Suggested for you');
  await look(w, '4-suggested');
  await hand.press(button(/^Use (all \d+|it)$/));
  await expect(page.getByText('All in use')).toBeVisible();
  await look(w, '4-suggested-used');
  await goOn();

  // 5. Vault. Left here, and gone on with from Settings › Setup.
  await opened('Give agents credentials safely');
  await look(w, '5-vault');
  await hand.press(button('Skip setup'));
  await expect(page.locator('[data-screen="wall"]')).toBeVisible();
  await expect(page.getByTestId('setup-tab')).toContainText('4 of 6');
  await look(w, '5-left');
  await settingsSetup();
  await expect(page.getByRole('main')).toContainText('Go on where you left off.');
  await look(w, '5-settings');
  await hand.press(button('Go on with setup'));
  await opened('Give agents credentials safely');
  await hand.press(button('Create vault…'));
  await look(w, '5-vault-passphrase', dialog());
  await hand.type(dialog().getByLabel('Passphrase', { exact: true }), PASSPHRASE);
  await hand.type(dialog().getByLabel('Passphrase again'), PASSPHRASE);
  await hand.press(button('Continue', dialog()));
  await expect(heading('Save your recovery code')).toBeVisible({ timeout: 30_000 });
  await look(w, '5-vault-code', dialog());
  await hand.press(dialog().getByRole('checkbox', { name: 'I have saved the code somewhere else' }));
  await hand.press(button('Done', dialog()));
  await expect(page.getByText('Your vault is ready')).toBeVisible();
  await look(w, '5-vault-ready');
  await goOn();

  // 6. First project: a folder with git, trusted, and on to its settings.
  await opened('Add your first project');
  await look(w, '6-project');
  await hand.press(button('Choose folder…'));
  if (phone) {
    await hand.press(button(SHOP, page.getByRole('list', { name: 'Folder contents' })));
    await hand.press(button('Select this folder'));
    await expect(button('Trust project')).toBeVisible();
    await look(w, '6-trust', dialog());
    await hand.press(button('Trust project'));
  }
  const list = page.getByRole('region', { name: new RegExp(`^(Set up ${SHOP}|${SHOP} is ready for Autopilot)$`) });
  await expect(list).toContainText('2 of 5 done', { timeout: 30_000 });
  // Settings opened on the list: the focus is there.
  await expect(page.locator('[id^="settings-project-setup-"]')).toBeFocused();
  await look(w, '7-setup-list');

  // Its parts: trust and the lockfile are there; the checks, how work lands, and a board.
  await hand.press(button('Add all 4…', list));
  if (phone) await hand.press(button('Accept checks'));
  await expect(list).toContainText('3 of 5 done', { timeout: 30_000 });
  await hand.press(button('Use Pull request', list));
  await expect(list).toContainText('4 of 5 done');
  await look(w, '7-setup-list-4');
  await hand.press(button('Go on with setup'));
  await expect(heading('oIDE is ready')).toBeVisible();
  await look(w, '8-ready');
  await hand.press(button(`Go on setting up ${SHOP}`));
  await hand.press(button('Create a board…', list));
  await expect(dialog().getByLabel('Title')).toHaveValue(`${SHOP} board`);
  await look(w, '7-new-board', dialog());
  await hand.press(button(/^Create/, dialog()));
  const board = page.getByRole('region', { name: `${SHOP} board (open)` });
  await expect(board).toBeVisible({ timeout: 30_000 });

  // All six steps and all five parts are done.
  await settingsSetup();
  await expect(page.getByRole('main')).toContainText('Everything is set up.');
  await expect(page.getByRole('main')).toContainText('5 of 5 parts set up');
  await expect(page.getByTestId('setup-tab')).toHaveCount(0);
  await look(w, '9-settings-done');
  await hand.press(button(`Open the setup list of ${SHOP}`));
  await expect(page.getByRole('region', { name: `${SHOP} is ready for Autopilot` })).toBeVisible();
  await look(w, '9-setup-list-done');
  await hand.press(button('Open the board', list));

  // Autopilot on. What is still missing (this repository has no remote for its pull requests) opens the readiness panel.
  await expect(board).toBeVisible();
  await look(w, '9-board');
  const autopilot = board.getByRole('switch', { name: 'Autopilot' });
  await hand.press(autopilot);
  if (phone) await hand.press(button('Switch Autopilot on', dialog()));
  await expect(autopilot).toHaveAttribute('aria-checked', 'true');
  const readiness = page.getByRole(phone ? 'dialog' : 'complementary', { name: 'Autopilot readiness' });
  await expect(readiness).toBeVisible();
  await expect(readiness).toContainText(/Ready: \d+ of \d+/);
  await look(w, '10-readiness', readiness);
}

test.describe.configure({ timeout: 300_000 });

let root: string;
test.beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'oide-e2e-setup-walk-'));
});
test.afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const FIRST_START = { OIDE_E2E_SETUP: '', OIDE_E2E_STT: SAYS, OIDE_CODEX_PATH: CODEX_REPLAY };

test('desktop, by keyboard only', async () => {
  const repo = makeShop(root);
  const userData = join(root, 'profile');
  // The system's own questions, which no test can answer in their window: trust, accepting the checks, Autopilot's first switch-on.
  const ctx = await launchApp({ ...FIRST_START, OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_CONFIRM: 'accept', OIDE_E2E_OPEN_PATHS: repo }, { userData, args: MICROPHONE });
  try {
    const win = await ctx.app.browserWindow(ctx.page);
    await win.evaluate((x) => x.setContentSize(1320, 860));
    await ctx.app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
    }, repo);
    await walk({ page: ctx.page, hand: keyboard(ctx.page), phone: false, userData });
    expect(ctx.consoleErrors).toEqual([]);
  } finally {
    await ctx.close();
  }
});

test('the web app on a phone, by touch', async () => {
  makeShop(root);
  const ctx = await launchWebApp({ ...FIRST_START, OIDE_WEB_BROWSE_ROOT: root, OIDE_WEB_START_PATH: root }, { phone: true, browserArgs: MICROPHONE });
  try {
    await walk({ page: ctx.page, hand: finger, phone: true, userData: ctx.userData });
    expect(ctx.consoleErrors).toEqual([]);
  } finally {
    await ctx.close();
  }
});
