import { mkdtempSync, realpathSync, renameSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { invoker, makeLineRepo, primaryNav } from './autopilot-setup';
import { expectFingerSize, expectInReach, goToScreen, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The frame on a phone (wiki phone.md › The frame), on the built web server in a real browser with touch: the bottom bar and
 * More, Status in place of the status bar, the top bar with five long project names, the command bar, a minimized Spawn draft,
 * and toasts and the connection banner above the bar.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
const SIZES = [PHONE, SMALL_PHONE];
/** With the on-screen keyboard open. */
const KEYBOARD = { width: 390, height: 420 };
const AREA = 'frame';
const NAMES = ['storefront', 'billing', 'warehouse', 'analytics', 'documentation'].map((n) => `${n}-service-with-a-really-long-project-name`);
const BOARD = 'Backlog of the storefront';
const PANEL = 'Release dashboard';

let ctx: LaunchedWebApp;
let page: Page;
let root: string;
let projects: Array<{ id: string; name: string }>;

test.describe.configure({ mode: 'serial', timeout: 60_000 });

const invoke = (command: string, input?: unknown) => invoker(page)(command, input);
const nav = () => primaryNav(page);
const more = () => nav().getByRole('button', { name: /^More/ });
const sheet = (name: string) => page.getByRole('dialog', { name, exact: true });
const header = () => page.getByRole('banner');
const box = async (l: Locator) => (await l.boundingBox())!;

test.beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'oide-e2e-frame-')));
  for (const name of NAMES) renameSync(makeLineRepo('oide-e2e-frame-repo-'), join(root, name));
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: root, OIDE_WEB_START_PATH: root }, { phone: true });
  page = ctx.page;
  page.setDefaultTimeout(10_000);
  projects = [];
  for (const name of NAMES) {
    const opened = invoke('projects.open', {});
    await page.getByRole('list', { name: 'Folder contents' }).getByRole('button', { name }).tap();
    await expect(page.getByLabel('Path', { exact: true })).toHaveValue(join(root, name));
    await page.getByRole('button', { name: 'Select this folder' }).tap();
    await page.getByRole('button', { name: 'Trust project' }).tap();
    projects.push((await opened) as { id: string; name: string });
  }
  // No built-in extension has a full-screen panel: one of them gets one in what the page is told. The event stream is kept
  // at hand, for a server's messages and its end.
  await page.route('**/_oide/invoke', async (route) => {
    if ((route.request().postDataJSON() as { command?: string }).command !== 'extensions.installed') return route.fallback();
    const response = await route.fetch();
    const result = (await response.json()) as { ok: boolean; value: Array<{ manifest: { oide: { contributes: { panels: unknown[] } } } }> };
    const [first] = result.value.filter((e) => e.manifest.oide.contributes.panels.length > 0);
    first!.manifest.oide.contributes.panels.push({ id: 'e2e.screen', title: PANEL, entry: 'dist/panel.html', location: 'screen' });
    await route.fulfill({ response, json: result });
  });
  await page.addInitScript(() => {
    const Real = window.EventSource;
    window.EventSource = class extends Real {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        Object.assign(window, { stream: this });
      }
    };
  });
  await page.reload();
  await expect(nav()).toBeVisible();
});

test.afterAll(async () => {
  await ctx?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

/** The app follows the visible window a moment after it changed (lib/viewport.ts). */
async function resize(size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await expect.poll(() => page.locator('#root').evaluate((el) => el.getBoundingClientRect().height)).toBe(size.height);
}
test.beforeEach(() => resize(PHONE));

/** An event as the server sends it. */
const fromServer = (event: string, payload: unknown) =>
  page.evaluate((data) => (window as unknown as { stream: EventSource }).stream.dispatchEvent(new MessageEvent('message', { data })), JSON.stringify({ event, payload }));

/** Wholly inside the window, and on top at its middle. */
async function expectTappable(control: Locator): Promise<void> {
  await expect(control).toBeInViewport({ ratio: 0.99 });
  await expect
    .poll(() =>
      control.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }),
    )
    .toBe(true);
}

/** Full width with small margins, above the bar, no text cut off, and every tab still under the finger. */
async function expectAboveBar(line: Locator, width: number): Promise<void> {
  const [b, bar] = [await box(line), await box(nav())];
  expect(b).toMatchObject({ x: 8, width: width - 16 });
  expect(b.y + b.height).toBeLessThanOrEqual(bar.y);
  expect(await line.evaluate((el) => [el, ...el.querySelectorAll('*')].every((e) => e.scrollWidth <= e.clientWidth + 1 || getComputedStyle(e).overflowX === 'visible'))).toBe(true);
  for (const tab of await nav().getByRole('button').all()) await expectTappable(tab);
}

test('every screen is one or two taps away, and the current one is marked', async () => {
  for (const size of SIZES) {
    await resize(size);
    // No rail and no status bar: the screen has the whole width.
    await expect(page.getByTestId('status-bar')).toHaveCount(0);
    expect(await box(page.locator('[data-screen]'))).toMatchObject({ x: 0, width: size.width });
    const bar = await box(nav());
    expect(bar).toMatchObject({ x: 0, width: size.width });
    expect(bar.y + bar.height).toBe(size.height);
    for (const tab of await nav().getByRole('button').all()) {
      await expectTappable(tab);
      await expectFingerSize(tab);
    }

    for (const [name, screen] of [['Artifacts', 'artifacts'], ['Source control', 'source-control'], ['Autopilot', 'autopilot'], ['Agents', 'wall']] as const) {
      await nav().getByRole('button', { name, exact: true }).tap();
      await expect(page.locator(`[data-screen="${screen}"]`)).toBeVisible();
      await expect(nav().locator('[aria-current]')).toHaveCount(1);
      await expect(nav().getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page');
    }
    await phoneShot(page, AREA, 'frame');

    for (const [name, screen] of [['Files', 'files'], ['Marketplace', 'marketplace'], ['Settings', 'settings'], [PANEL, 'extension']] as const) {
      await more().tap();
      const row = sheet('More').getByRole('button', { name: new RegExp(`^${name}`) });
      await expectFingerSize(row);
      await expectTappable(row);
      await row.tap();
      await expect(page.locator(`[data-screen="${screen}"]`)).toBeVisible();
      await expect(sheet('More')).toHaveCount(0);
      await expect(nav().locator('[aria-current]')).toHaveCount(1);
      await expect(more()).toHaveAttribute('aria-current', 'true');
      await more().tap();
      await expect(sheet('More').locator('[aria-current="page"]')).toContainText(name);
      await expectInReach(sheet('More'));
      if (screen === 'files') await phoneShot(page, AREA, 'more');
      await sheet('More').getByRole('button', { name: 'Close' }).tap();
      await expect(sheet('More')).toHaveCount(0);
    }
  }
});

test('More closes by Back and by a tap beside it, which reaches nothing under it', async () => {
  await goToScreen(page, 'Agents');
  await more().tap();
  await expect(sheet('More')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (history.state as { oideBackSteps?: number } | null)?.oideBackSteps ?? 0)).toBe(1);
  await page.goBack();
  await expect(sheet('More')).toHaveCount(0);
  await expect(page.locator('[data-screen="wall"]')).toBeVisible();

  await more().tap();
  await page.evaluate(() => {
    Object.assign(window, { under: [] as string[] });
    document.addEventListener('click', (e) => (window as unknown as { under: string[] }).under.push((e.target as Element).closest('[data-screen]') ? 'screen' : 'scrim'), true);
  });
  await page.touchscreen.tap(195, 200);
  await expect(sheet('More')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { under: string[] }).under)).toEqual(['scrim']);
});

test('with five long project names every control of the top bar is in view, and the scope is a select', async () => {
  const scope = header().getByRole('combobox', { name: 'Project scope' });
  for (const size of SIZES) {
    await resize(size);
    for (const screen of ['Files', 'Source control', 'Autopilot']) {
      await goToScreen(page, screen);
      for (const id of [projects[0]!.id, 'all']) {
        await scope.selectOption(id);
        const controls = await header().locator('button:visible, select:visible').all();
        expect(controls.length).toBeGreaterThanOrEqual(4);
        for (const c of controls) await expectTappable(c);
        await expect(header().getByRole('button', { name: /^Orchestrator, / })).toBeVisible();
        await expect(header().getByRole('button', { name: 'Talk to the orchestrator' })).toBeVisible();
        await expectInReach(header());
        // Neighbours do not overlap.
        const boxes = (await Promise.all(controls.map(box))).sort((a, b) => a.x - b.x);
        boxes.slice(1).forEach((b, i) => expect(b.x).toBeGreaterThanOrEqual(boxes[i]!.x + boxes[i]!.width - 0.5));
        if (id !== 'all') await phoneShot(page, AREA, `top-bar-${screen.toLowerCase().replace(' ', '-')}`);
      }
      expect((await scope.locator('option').allTextContents()).sort()).toEqual(['All projects', ...NAMES].sort());
    }
  }
});

test('the command bar has the full width and no key hints, and its results end above the keyboard', async () => {
  await goToScreen(page, 'Agents');
  const bar = sheet('Command bar');
  for (const size of SIZES) {
    await resize(size);
    await header().getByRole('button', { name: /^Spawn an agent, jump to a session/ }).tap();
    expect(await box(bar)).toMatchObject({ x: 8, width: size.width - 16 });
    await expect(bar.locator('kbd:visible')).toHaveCount(0);
    await expect(bar.getByText('to move')).toBeHidden();
    await phoneShot(page, AREA, 'command-bar');
    await resize({ ...size, height: KEYBOARD.height });
    await expect(nav()).toHaveCount(0);
    const list = bar.getByRole('listbox');
    const at = await box(bar);
    expect(at.y + at.height).toBeLessThanOrEqual(KEYBOARD.height);
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await list.getByRole('option').last().scrollIntoViewIfNeeded();
    await expectTappable(list.getByRole('option').last());
    await phoneShot(page, AREA, 'command-bar-keyboard');
    await resize(size);
    await bar.getByRole('button', { name: 'Close' }).tap();
    await expect(bar).toHaveCount(0);
  }
  await header().getByRole('button', { name: /^Spawn an agent, jump to a session/ }).tap();
  await bar.getByRole('option', { name: 'Go to Settings' }).tap();
  await expect(page.locator('[data-screen="settings"]')).toBeVisible();
});

test('the bar is gone while the keyboard is open, and stays in a low window without one', async () => {
  await goToScreen(page, 'Source control');
  await resize(KEYBOARD);
  await expect(nav()).toBeVisible();
  await resize(PHONE);
  await goToScreen(page, 'Artifacts');
  await page.getByRole('searchbox', { name: 'Search artifacts' }).focus();
  await resize(KEYBOARD);
  await expect(nav()).toHaveCount(0);
  await resize(PHONE);
  await expect(nav()).toBeVisible();
});

test('the bar keeps out of the inset of a phone that lets the page use it', async () => {
  const cdp = await page.context().newCDPSession(page);
  const before = (await box(nav())).height;
  await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: { bottom: 34 } } as never);
  await expect.poll(async () => (await box(nav())).height).toBe(before + 34);
  const tab = await box(more());
  expect(tab.y + tab.height).toBeLessThanOrEqual(PHONE.height - 34);
  await cdp.send('Emulation.setSafeAreaInsetsOverride' as never, { insets: {} } as never);
  await expect.poll(async () => (await box(nav())).height).toBe(before);
  await cdp.detach();
});

test('Status has what the status bar shows, as text, and pauses and resumes', async () => {
  const [project] = projects;
  // Work lands on main here, and Autopilot is on for a board with a card nobody approved.
  const checks = (await invoke('checks.forProject', { projectId: project!.id })) as { hash: string };
  await accept('checks.accept', { projectId: project!.id, hash: checks.hash });
  await accept('settings.update', { patch: { agents: { autopilot: { triage: false }, landing: { mode: { [project!.id]: 'merge_main' }, localMerge: { [project!.id]: { push: false } } } } } });
  const board = (await invoke('artifacts.create', { title: BOARD, kind: 'board', projectId: project!.id, location: 'app-data' })) as { id: string };
  await accept('autopilot.setEnabled', { boardId: board.id, enabled: true });

  await goToScreen(page, 'Agents');
  await more().tap();
  await sheet('More').getByRole('button', { name: /^Status/ }).tap();
  const status = sheet('Status');
  await expect(status).toBeVisible();
  await expect(sheet('More')).toHaveCount(0);
  const part = (name: string) => status.getByRole('region', { name, exact: true });
  await expect(part('Agent CLIs')).toContainText('Claude Code');
  await expect(part('Agent CLIs').getByRole('button', { name: 'Open Settings › Claude Code' })).toBeVisible();
  await expect(part('Plan usage')).toContainText('No plan usage yet');
  await expect(part('Tokens today')).toContainText('used by oIDE agents today');
  await expect(part('Autopilot').first()).toContainText(`Autopilot · ${BOARD} · 0 running · 0 queued`);
  await expect(part('Landing')).toContainText('Landing · 0 waiting');
  await expect(part('Landing')).toContainText('Merges Verified work into main on this machine');
  await expect(part('Notifications')).toContainText('On: oIDE notifies you');
  await expect(part('Open now')).toContainText('5 projects open');
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await expectInReach(status);
    for (const button of await status.getByRole('button').all()) await expectFingerSize(button);
    expect(await status.evaluate((el) => el.lastElementChild!.scrollWidth <= el.lastElementChild!.clientWidth)).toBe(true);
    await status.evaluate((el) => (el.lastElementChild!.scrollTop = 0));
    await phoneShot(page, AREA, 'status');
    await status.evaluate((el) => (el.lastElementChild!.scrollTop = el.lastElementChild!.scrollHeight));
    await phoneShot(page, AREA, 'status-end');
  }

  for (const what of ['Autopilot', 'landing']) {
    await status.getByRole('button', { name: `Pause ${what}` }).tap();
    await status.getByRole('button', { name: `Resume ${what}` }).tap();
    await expect(status.getByRole('button', { name: `Pause ${what}` })).toBeVisible();
  }
  await status.getByRole('button', { name: 'Pause notifications for 4 hours' }).tap();
  await expect(part('Notifications')).toContainText(/paused until|Paused until/);
  await status.getByRole('button', { name: 'Resume notifications' }).tap();
  await expect(part('Notifications')).toContainText('On: oIDE notifies you');

  await status.getByRole('button', { name: 'Open Usage' }).tap();
  await expect(page.locator('[data-screen="usage"]')).toBeVisible();
  await expect(status).toHaveCount(0);
});

/** A command the web page may ask the person about first. */
async function accept(command: string, input: unknown): Promise<void> {
  let over = false;
  const done = invoke(command, input).finally(() => (over = true));
  const ask = page.getByRole('dialog').getByRole('button').last();
  while (!over) {
    if (await ask.isVisible()) await ask.tap({ timeout: 1000 }).catch(() => undefined);
    else await page.waitForTimeout(50);
  }
  await done;
}

test('a dot on More says that something in Status needs the person, and More says what', async () => {
  await expect(page.getByTestId('more-needs')).toHaveCount(0);
  await fromServer('landing.changed', { paused: false, projects: [{ projectId: projects[0]!.id, push: false, queued: [], holding: 'main_dirty' }] });
  await expect(nav().getByRole('button', { name: 'More: something in Status needs you' })).toBeVisible();
  await expect(page.getByTestId('more-needs')).toBeVisible();
  await more().tap();
  await expect(sheet('More').getByRole('button', { name: /^Status/ })).toContainText('Landing waits for you');
  await fromServer('landing.changed', { paused: false, projects: [] });
  await expect(page.getByTestId('more-needs')).toHaveCount(0);
  await sheet('More').getByRole('button', { name: 'Close' }).tap();
});

test('a minimized Spawn draft is a chip above the bar: opened again, then discarded', async () => {
  await goToScreen(page, 'Agents');
  await page.getByRole('main').getByRole('button', { name: /Spawn agent/ }).first().tap();
  const spawn = sheet('Spawn an agent');
  await spawn.getByLabel('Goal').fill('Tidy up the storefront');
  await spawn.getByRole('button', { name: /^Minimize/ }).tap();
  const chip = page.getByTestId('spawn-dock-tab');
  const restore = chip.getByRole('button', { name: /^Restore Spawn an agent/ });
  const discard = chip.getByRole('button', { name: 'Discard the minimized agent draft' });
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    expect((await box(chip)).y + (await box(chip)).height).toBeLessThanOrEqual((await box(nav())).y);
    for (const b of [restore, discard]) {
      await expectTappable(b);
      await expectFingerSize(b);
    }
    await phoneShot(page, AREA, 'spawn-draft');
  }
  // The draft waits on other screens too.
  await goToScreen(page, 'Source control');
  await restore.tap();
  await expect(spawn.getByLabel('Goal')).toHaveValue('Tidy up the storefront');
  await spawn.getByRole('button', { name: /^Minimize/ }).tap();
  await discard.tap();
  await page.getByRole('dialog').getByRole('button', { name: /^Discard/ }).tap();
  await expect(chip).toHaveCount(0);
});

test('an error toast with an action and the "server restarted" banner are read in full, together, and cover no navigation', async () => {
  await goToScreen(page, 'Source control');
  const message = 'Fix the invoice totals stopped with an error: the API answered 529 (overloaded) five times in a row, and the last answer named no time to try again';
  await fromServer('notify', { level: 'error', message, url: 'https://getoide.com/' });
  const toast = page.getByTestId('toasts').getByRole('alert');
  await expect(toast).toContainText(message);
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await expectAboveBar(toast, size.width);
    for (const name of ['View', /^Dismiss/]) await expectTappable(toast.getByRole('button', { name }));
    await phoneShot(page, AREA, 'toast');
  }

  // The stream ends for good and the server answers its health check: it restarted.
  await page.evaluate(() => {
    const { stream } = window as unknown as { stream: EventSource };
    stream.close();
    stream.dispatchEvent(new Event('error'));
  });
  const banner = page.getByRole('status').filter({ hasText: 'The oIDE server restarted. Reload to reconnect (save or copy unsaved work first).' });
  await expect(banner).toBeVisible({ timeout: 20_000 });
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await expectAboveBar(banner, size.width);
    await expectAboveBar(toast, size.width);
    const [t, b] = [await box(toast), await box(banner)];
    expect(t.y + t.height).toBeLessThanOrEqual(b.y);
    await phoneShot(page, AREA, 'banner-and-toast');
  }
  await toast.getByRole('button', { name: /^Dismiss/ }).tap();
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await phoneShot(page, AREA, 'banner');
  }
  await banner.getByRole('button', { name: 'Reload' }).tap();
  await expect(banner).toHaveCount(0);
  await expect(nav()).toBeVisible();
});
