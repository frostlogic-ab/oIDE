import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { forgetSetup, launchApp, type LaunchedApp } from './app';
import { launchWebApp } from './web-app';

/**
 * First-run setup opens by itself (docs/wiki/pages/setup.md › Opening by itself): once, on the very first start, in one
 * window. `OIDE_E2E_SETUP: ''` is that first start; every other spec starts with setup left.
 */

const FIRST_START = { OIDE_E2E_SETUP: '' };
/** The privacy question can come: requests go to a file, never to the network. */
const asking = (userData: string) => ({ ...FIRST_START, OIDE_E2E_TIPS: '', OIDE_TELEMETRY: '', DO_NOT_TRACK: '', OIDE_TELEMETRY_SINK: join(userData, 'sink.jsonl') });
/** What main sent so far. */
const sent = (userData: string): Array<{ url?: string; name?: string; data?: unknown }> => {
  const file = join(userData, 'sink.jsonl');
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  return lines.flatMap((l) => (JSON.parse(l) as { body: { payload: object } | Array<{ payload: object }> }).body).map((b) => b.payload);
};
/** Past the privacy question's 1.2 s, What's new's 1.6 s and the first tip's 1.5 s. */
const SETTLED_MS = 3_500;

type Invoke = (command: string, input: unknown) => Promise<unknown>;
const invoke = (page: Page, command: string, input?: unknown) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

const setup = (page: Page) => page.locator('[data-screen="setup"]');
const agents = (page: Page) => page.locator('[data-screen="wall"]');
const firstStep = (page: Page) => page.getByRole('heading', { name: 'How do you want to work?' });
const skip = (page: Page) => page.getByRole('button', { name: 'Skip setup' }).click();
const tab = (page: Page) => page.getByTestId('setup-tab');
const question = (page: Page) => page.getByRole('dialog', { name: 'Help make oIDE better for you' });
const tip = (page: Page) => page.getByRole('dialog', { name: 'Finish setup any time' });

let userData: string;
let ctx: LaunchedApp | undefined;
test.beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'oide-e2e-first-start-'));
});
test.afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
  await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

/** oIDE started (again) on this test's profile. */
async function start(env: Record<string, string>, args: string[] = []): Promise<LaunchedApp> {
  await ctx?.close();
  ctx = undefined;
  ctx = await launchApp(env, { userData, args });
  return ctx;
}

test('the first start opens setup; skipping it leads to the privacy question, then the tab and its tip; it never opens again', async () => {
  test.setTimeout(120_000);
  const { app, page, consoleErrors } = await start(asking(userData));
  await expect(firstStep(page)).toBeVisible();
  await expect(agents(page)).toHaveCount(0);
  // The first screen this window reports is setup: Agents was not there before it.
  await expect.poll(() => sent(userData).map((p) => p.url), { timeout: 15_000 }).toEqual(['/setup']);
  // Another window opens on Agents, and its question waits too.
  const opening = app.waitForEvent('window');
  await invoke(page, 'app.newWindow', { from: 'command' });
  const second = await opening;
  await expect(agents(second)).toBeVisible();
  await page.waitForTimeout(SETTLED_MS);
  for (const w of [page, second]) await expect(w.getByRole('dialog')).toHaveCount(0);
  await expect(setup(page)).toBeVisible();

  await skip(page);
  await expect(agents(page)).toBeVisible();
  await expect(tab(page)).toBeVisible();
  for (const w of [page, second]) await expect(question(w)).toBeVisible();
  // The tip comes after the question, not over it.
  await page.waitForTimeout(SETTLED_MS);
  await expect(page.getByRole('dialog')).toHaveCount(1);
  // Nothing but bare screen views before the answer: no name, no data.
  for (const p of sent(userData)) expect([p.url, p.name, p.data]).toEqual([expect.stringMatching(/^\/(setup|wall)$/), undefined, undefined]);
  await question(page).getByRole('button', { name: 'No thanks' }).click();
  await expect(question(second)).toBeHidden();
  await second.close();
  await expect(tip(page)).toBeVisible();
  await expect(tab(page)).toHaveText(/^Setup\d of 6 done$/);
  await expect(page.getByTestId('whats-new')).toHaveCount(0);
  expect(consoleErrors).toEqual([]);

  const again = await start(asking(userData));
  await expect(agents(again.page)).toBeVisible();
  await expect(tab(again.page)).toBeVisible();
  await again.page.waitForTimeout(SETTLED_MS);
  await expect(setup(again.page)).toHaveCount(0);
  await expect(question(again.page)).toHaveCount(0);
  expect(again.consoleErrors).toEqual([]);
});

test('oIDE quit in the middle of setup: the next start has the tab, not setup', async () => {
  const { page } = await start(FIRST_START);
  await expect(firstStep(page)).toBeVisible();
  await page.getByRole('button', { name: 'Skip this step' }).click();
  await expect(firstStep(page)).toHaveCount(0);
  const again = await start(FIRST_START);
  await expect(agents(again.page)).toBeVisible();
  await expect(tab(again.page)).toBeVisible();
  await expect(setup(again.page)).toHaveCount(0);
});

test('a file that opened oIDE wins, and setup waits in the status bar', async () => {
  const file = join(userData, 'notes.md');
  writeFileSync(file, '# notes\n');
  const { page } = await start(FIRST_START, [file]);
  await expect(page.locator('[data-screen="files"]')).toBeVisible();
  await expect(tab(page)).toBeVisible();
  expect(await invoke(page, 'setup.get')).toMatchObject({ opened: true, left: true });
});

test('in the web app one of two tabs opens setup, and a reload does not open it again', async () => {
  test.setTimeout(120_000);
  const web = await launchWebApp(FIRST_START);
  try {
    const { page } = web;
    await expect(firstStep(page)).toBeVisible();
    const other = await web.openTab();
    await expect(agents(other)).toBeVisible();
    await expect(setup(other)).toHaveCount(0);
    // Setup is still open in the first one.
    await expect(tab(other)).toHaveCount(0);
    await page.reload();
    await expect(agents(page)).toBeVisible();
    await expect(setup(page)).toHaveCount(0);
    for (const t of [page, other]) await expect(tab(t)).toBeVisible();
    expect(web.consoleErrors).toEqual([]);
  } finally {
    await web.close();
  }
});

/** What makes a profile one somebody used, before setup existed on it. */
const USED: Array<[what: string, use: (page: Page) => Promise<unknown>, lastVersion: boolean]> = [
  ['a project', (page) => invoke(page, 'projects.open', { path: join(userData, 'shop') }), false],
  ['a last version', async () => undefined, true],
  ['an answered question', (page) => invoke(page, 'settings.update', { patch: { privacy: { consentAnswered: true } } }), false],
];
for (const [what, use, lastVersion] of USED) {
  test(`a profile with ${what} starts in Agents, without the tab`, async () => {
    const repo = join(userData, 'shop');
    execFileSync('git', ['init', '-q', repo]);
    const { page } = await start({ OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: repo });
    await expect(agents(page)).toBeVisible();
    await use(page);
    await ctx?.close();
    ctx = undefined;
    forgetSetup(userData, { lastVersion });
    const again = await start(FIRST_START);
    await expect(agents(again.page)).toBeVisible();
    expect(await invoke(again.page, 'setup.get')).toMatchObject({ origin: 'existing', opened: false, tabShown: false });
    await again.page.waitForTimeout(1_000);
    await expect(setup(again.page)).toHaveCount(0);
    await expect(tab(again.page)).toHaveCount(0);
  });
}
