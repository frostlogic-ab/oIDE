import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { gitIn, invoker, primaryNav } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The Agents screen on a phone (wiki screen-wall.md › On a phone), by tapping only: the Projects sheet, a project's menu,
 * Pull, choosing an agent, answering on a tile, and Archived. Two projects; the built web server in a real browser with
 * touch. The fake CLI's `script` scenario asks for the permissions.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
const AREA = 'agents';

const SHOP = 'storefront';
const DOCS = 'docs-site-with-a-name-that-is-longer-than-the-screen';
const ASKS = 'Move the checkout to the new payment service';
const ASKS_SHORT = 'Clean the old drafts';
const REPLIES = 'Fix the broken links';
/** 40 characters. */
const DONE = 'Show the delivery date on the order page';
const LARGE = 'Move the prices to the new table';
const COMMAND = Array.from({ length: 40 }, (_, i) => `echo "step ${i + 1} of a long command"`).join(' &&\n');

type Agent = { id: string; title: string; status: string; worktreePath?: string; diff?: { files: number; additions: number; deletions: number } };

let root: string;
let ctx: LaunchedWebApp;
let page: Page;

test.describe.configure({ mode: 'serial', timeout: 90_000 });

const invoke = (command: string, input?: unknown) => invoker(page)(command, input);
const main = () => page.getByRole('main', { name: 'Agents' });
const projectsButton = () => main().getByRole('button', { name: /^Projects: / });
const sheet = () => page.getByRole('dialog', { name: 'Projects', exact: true });
const group = (name: string) => sheet().getByRole('group', { name, exact: true });
const view = (name: string | RegExp) => main().getByRole('radiogroup', { name: 'Show agents' }).getByRole('radio', { name });
const card = (title: string) => main().getByRole('article', { name: new RegExp(`^${title}`) });
const agents = async () => (await invoke('agents.list')) as Agent[];
const statusOf = async (title: string) => (await agents()).find((a) => a.title === title)?.status;

/** The app follows the visible window a moment after it changed (lib/viewport.ts). */
async function resize(size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await expect.poll(() => page.locator('#root').evaluate((el) => el.getBoundingClientRect().height)).toBe(size.height);
}

/** The same picture at both phone sizes; every control in `scope` can be reached in both. */
async function shots(name: string, scope: Page | Locator): Promise<void> {
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await expectInReach(scope);
    await phoneShot(page, AREA, name);
  }
}

/** Main has the whole window, and nothing in it is wider. */
async function expectFullWidth(): Promise<void> {
  const box = (await main().boundingBox())!;
  expect([box.x, box.width]).toEqual([0, page.viewportSize()!.width]);
  expect(await main().evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
}

/** The list's rows have one height: all that a row holds is inside its border, at the top too, where scrollHeight does not count. */
async function expectInsideRow(row: Locator): Promise<void> {
  const outside = await row.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return [...el.querySelectorAll('*')]
      .filter((c) => {
        const r = c.getBoundingClientRect();
        return r.top < box.top + 1 || r.bottom > box.bottom - 1 || r.left < box.left + 1 || r.right > box.right - 1;
      })
      .map((c) => `${c.tagName} ${c.textContent}`);
  });
  expect(outside).toEqual([]);
}

async function openSheet(): Promise<void> {
  await projectsButton().tap();
  await expect(sheet()).toBeVisible();
}

/** The browser's Back, once what is open has its step in the history: a moment after it opened (lib/backStep.ts). */
async function back(): Promise<void> {
  await expect.poll(() => page.evaluate(() => (history.state as { oideBackSteps?: number } | null)?.oideBackSteps ?? 0)).toBe(1);
  await page.goBack();
}

async function addProject(name: string): Promise<{ id: string }> {
  const opened = invoke('projects.open', {});
  await page.getByRole('list', { name: 'Folder contents' }).getByRole('button', { name }).tap();
  await expect(page.getByLabel('Path', { exact: true })).toHaveValue(join(root, name));
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  return (await opened) as { id: string };
}

async function spawn(projectId: string, title: string, goal: string, status: string, mode = 'default'): Promise<void> {
  await invoke('agents.spawn', { projectId, title, goal, mode, strategy: { kind: 'single', lead: { model: 'sonnet' } } });
  await expect.poll(() => statusOf(title), { timeout: 15_000 }).toBe(status);
}

/** Toasts lie over the page for a few seconds. */
const toastsGone = () => expect(page.getByRole('button', { name: /^Dismiss/ })).toHaveCount(0, { timeout: 20_000 });

/** A repository one commit behind its origin. */
function makeRepo(name: string): void {
  const repo = join(root, name);
  const origin = join(root, 'remotes', `${name}.git`);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  const git = gitIn(repo);
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  mkdirSync(join(repo, '.oide'));
  writeFileSync(join(repo, '.oide', 'permissions.json'), JSON.stringify({ version: 1, allow: ['Bash(npm test)', 'Bash(git add:*)'] }));
  writeFileSync(join(repo, 'prices.csv'), 'old\n'.repeat(340));
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
  git('remote', 'add', 'origin', origin);
  git('commit', '-q', '--allow-empty', '-m', 'a commit from someone else');
  git('push', '-q', '-u', 'origin', 'main');
  git('reset', '-q', '--hard', 'HEAD~1');
}

test.beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'oide-e2e-agents-')));
  makeRepo(SHOP);
  makeRepo(DOCS);
  const script = join(root, 'script.json');
  writeFileSync(
    script,
    JSON.stringify({
      turns: [
        { has: 'run the long one', calls: [{ tool: 'Bash', input: { command: COMMAND, description: 'Many steps' } }], say: 'It ran.' },
        { has: 'run the short one', calls: [{ tool: 'Bash', input: { command: 'rm -rf drafts', description: 'Delete the drafts' } }], say: 'Then not.' },
      ],
      otherwise: 'Noted. Shall I look at the pages in the archive too?',
    }),
  );
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: root, OIDE_WEB_START_PATH: root }, { phone: true });
  page = ctx.page;
  page.setDefaultTimeout(10_000);
  // Extra CLI flags ask the person first (SEC-07).
  const saved = invoke('settings.update', { patch: { claude: { extraFlags: `--fake-scenario script --fake-script ${script}`.split('\\').join('/') } } });
  await page.getByRole('dialog').getByRole('button').last().tap();
  await saved;
});
test.afterAll(async () => {
  await ctx?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

test('the empty screens fit: no project, then no agent', async () => {
  await expect(main().getByText('Start a project')).toBeVisible();
  await expect(projectsButton()).toHaveCount(0);
  await shots('empty-no-project', main());
  await expectFullWidth();

  await addProject(SHOP);
  await addProject(DOCS);
  await expect(main().getByText('No agents yet')).toBeVisible();
  await toastsGone();
  await shots('empty', main());
  await expectFullWidth();
});

test('Line, Tiles and Archived have the whole width, and nothing is cut off', async () => {
  const list = (await invoke('projects.list')) as Array<{ id: string; name: string }>;
  const idOf = (name: string) => list.find((p) => p.name === name)!.id;
  await spawn(idOf(SHOP), DONE, 'Add feature.txt [fake-scenario:review]', 'ready-for-review', 'acceptEdits');
  await spawn(idOf(DOCS), REPLIES, 'Say hello', 'has-question');
  await spawn(idOf(DOCS), ASKS_SHORT, 'run the short one', 'needs-permission');
  await spawn(idOf(DOCS), ASKS, 'run the long one', 'needs-permission');
  await toastsGone();

  await expect(view('Line')).toBeChecked();
  await shots('line', page);
  for (const [name, picture] of [['Tiles', 'tiles'], [/^Archived/, 'archived-empty']] as const) {
    await view(name).tap();
    await expect(view(name)).toBeChecked();
    await shots(picture, page);
  }
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    for (const name of [/^Archived/, 'Line', 'Tiles'] as const) {
      await view(name).tap();
      await expectFullWidth();
      await expectFingerSize(view(name));
    }
    for (const tile of await main().getByRole('article').all()) {
      const b = (await tile.boundingBox())!;
      expect([b.x, b.width]).toEqual([12, size.width - 24]);
    }
    await expectFingerSize(projectsButton());
  }
  await expectFieldText(main());
});

test('the Projects sheet opens from the bar, and Close and Back close it', async () => {
  await expect(page.locator('[data-panel="wall.projects"]')).toBeHidden();
  await expect(projectsButton()).toHaveAccessibleName('Projects: All projects');
  await openSheet();
  await shots('projects', sheet());
  for (const name of [`Actions for ${SHOP}`, /^Pull 1 new commit/, new RegExp(`^${SHOP}`), DONE]) await expectFingerSize(group(SHOP).getByRole('button', { name }));
  await expectFingerSize(sheet().getByRole('button', { name: /^All projects/ }));
  await sheet().getByRole('button', { name: 'Close' }).tap();
  await expect(sheet()).toHaveCount(0);
  await openSheet();
  await back();
  await expect(sheet()).toHaveCount(0);
  await expect(main()).toBeVisible();
});

test('every entry of a project’s menu can be reached, and a project is added and pulled', async () => {
  await openSheet();
  const more = group(DOCS).getByRole('button', { name: `Actions for ${DOCS}` });
  const menu = page.getByRole('menu', { name: `Actions for ${DOCS}` });
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await more.tap();
    await expect(menu.getByRole('menuitem')).toHaveCount(11);
    for (const item of await menu.getByRole('menuitem').all()) {
      await item.scrollIntoViewIfNeeded();
      await expect(item).toBeInViewport({ ratio: 1 });
      await expectFingerSize(item);
    }
    await phoneShot(page, AREA, 'project-menu');
    await page.touchscreen.tap(120, 22);
    await expect(menu).toHaveCount(0);
  }
  // Its dialogs lie over the sheet.
  await more.tap();
  await menu.getByRole('menuitem', { name: 'Remove & delete folder…' }).tap();
  const confirm = page.getByRole('dialog', { name: `Delete ${DOCS}?` });
  await expectInReach(confirm);
  await phoneShot(page, AREA, 'project-delete');
  await confirm.getByRole('button', { name: 'Cancel' }).tap();
  await expect(sheet()).toBeVisible();

  await group(SHOP).getByRole('button', { name: /^Pull 1 new commit/ }).tap();
  await expect(group(SHOP).getByRole('button', { name: /^Pull/ })).toHaveCount(0);
  expect(gitIn(join(root, SHOP))('log', '-1', '--format=%s')).toBe('a commit from someone else');

  await sheet().getByRole('button', { name: 'New project' }).tap();
  const adding = page.getByRole('dialog', { name: 'New project' });
  await expect(adding).toBeVisible();
  await expectInReach(adding);
  await adding.getByRole('button', { name: 'Close' }).tap();
  await expect(sheet()).toBeVisible();

  // Spawn lies over the screen: back from it, the sheet is closed.
  await more.tap();
  await menu.getByRole('menuitem', { name: 'New agent…' }).tap();
  await expect(page.getByRole('dialog', { name: /^Spawn/ })).toBeVisible();
  await expect(sheet()).toHaveCount(0);
  await back();
  await expect(projectsButton()).toBeVisible();
});

test('choosing a project closes the sheet and scopes the screen; choosing it again keeps it', async () => {
  for (const _ of ['chosen', 'chosen again']) {
    await openSheet();
    await group(DOCS).getByRole('button', { name: new RegExp(`^${DOCS}`) }).tap();
    await expect(sheet()).toHaveCount(0);
    await expect(projectsButton()).toHaveAccessibleName(`Projects: ${DOCS}`);
    await expect(card(REPLIES)).toBeVisible();
    await expect(card(DONE)).toHaveCount(0);
  }
  await shots('tiles-one-project', main());
  await expectFullWidth();
});

test('choosing an agent closes the sheet and shows it: on the Line, in Tiles where a chip hid it, and from Archived', async () => {
  const chosen = async (title: string, project: string) => {
    await openSheet();
    await group(project).getByRole('button', { name: title, exact: true }).tap();
    await expect(sheet()).toHaveCount(0);
    const at = main().locator(`[id^="wall-tile-"]`, { hasText: title });
    await expect(at).toBeFocused();
    await expect(at).toBeInViewport();
  };
  await main().getByRole('button', { name: /^Review · / }).tap();
  await chosen(REPLIES, DOCS);
  // Out of the project shown now.
  await chosen(DONE, SHOP);
  await view(/^Archived/).tap();
  await chosen(ASKS, DOCS);
  await expect(view('Tiles')).toBeChecked();
  await view('Line').tap();
  await chosen(REPLIES, DOCS);
  await view('Tiles').tap();
});

test('a permission: the whole command can be read before Allow once, which runs it; Deny refuses', async () => {
  const tile = card(ASKS);
  await tile.scrollIntoViewIfNeeded();
  await expect(tile.getByRole('button', { name: 'Allow once' })).toHaveCount(0);
  await tile.getByRole('button', { name: 'Show all' }).tap();
  const whole = tile.getByRole('region', { name: 'All of what it asks for' });
  await expect(whole).toHaveText(COMMAND);
  await whole.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  expect(await whole.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const allow = tile.getByRole('button', { name: 'Allow once', exact: true });
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await tile.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expectInReach(tile);
    // No key to press: no hint on the buttons of the focused tile.
    await expect(tile.locator('kbd')).toHaveCount(0);
    await phoneShot(page, AREA, 'tile-permission');
  }
  expect((await tile.getByRole('button', { name: 'Deny' }).boundingBox())!.y).toBe((await allow.boundingBox())!.y);
  for (const name of ['Allow once', 'Deny', `Always in ${DOCS}`]) await expectFingerSize(tile.getByRole('button', { name }));
  // A tap within half a second after Show all is taken for a double tap and allows nothing (SETTLE_MS).
  await page.waitForTimeout(600);
  await allow.tap();
  await expect.poll(() => statusOf(ASKS)).toBe('turn-ended');

  await card(ASKS_SHORT).getByRole('button', { name: 'Deny' }).tap();
  await expect.poll(() => statusOf(ASKS_SHORT)).toBe('turn-ended');
});

test('a tile: reply, open and archive', async () => {
  await toastsGone();
  const tile = card(REPLIES);
  const field = tile.getByLabel(`Reply to ${REPLIES}`);
  await field.tap();
  await field.fill('Yes, those too');
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await tile.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expectInReach(tile);
    await phoneShot(page, AREA, 'tile-reply');
  }
  await expectFingerSize(field);
  for (const name of ['Attach file', 'Sketch', 'Send']) await expectFingerSize(tile.getByRole('button', { name, exact: true }));
  await tile.getByRole('button', { name: 'Send', exact: true }).tap();
  await expect(field).toHaveValue('');

  await tile.getByRole('heading', { name: REPLIES }).tap();
  await expect(page.locator('[data-screen="focus"]')).toBeVisible();
  await expect(page.locator('[data-screen="focus"]').getByText('Yes, those too')).toBeVisible();
  await primaryNav(page).getByRole('button', { name: 'Agents', exact: true }).tap();

  await toastsGone();
  await card(DONE).getByRole('button', { name: `Archive ${DONE}` }).tap();
  await expect(card(DONE)).toHaveCount(0);
});

test('Archived: a title of 40 characters is whole, and open, unarchive and delete work', async () => {
  await toastsGone();
  await view('Archived (1)').tap();
  const row = card(DONE);
  const title = row.getByRole('heading', { name: DONE });
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    await expect(title).toBeVisible();
    expect(await title.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await expectFullWidth();
    await expectInReach(main());
    await expectInsideRow(row);
    await phoneShot(page, AREA, 'archived');
  }
  await expectFieldText(main());
  for (const c of [row.getByRole('link', { name: `Open ${DONE}` }), row.getByRole('button', { name: `Unarchive ${DONE}` }), row.getByRole('button', { name: `Actions for ${DONE}` })]) await expectFingerSize(c);

  await row.getByRole('link', { name: `Open ${DONE}` }).tap();
  await expect(page.locator('[data-screen="focus"]')).toBeVisible();
  await primaryNav(page).getByRole('button', { name: 'Agents', exact: true }).tap();
  await expect(row).toBeVisible();

  await row.getByRole('button', { name: `Unarchive ${DONE}` }).tap();
  await expect(row).toHaveCount(0);
  await toastsGone();
  await view('Tiles').tap();
  await card(DONE).getByRole('button', { name: `Archive ${DONE}` }).tap();
  await toastsGone();
  await view('Archived (1)').tap();

  await row.getByRole('button', { name: `Actions for ${DONE}` }).tap();
  const menu = page.getByRole('menu', { name: `Actions for ${DONE}` });
  await expectInReach(menu);
  await phoneShot(page, AREA, 'archived-menu');
  await menu.getByRole('menuitem', { name: 'Delete permanently…' }).tap();
  const confirm = page.getByRole('dialog');
  await expectInReach(confirm);
  await confirm.getByRole('button', { name: /Delete/ }).tap();
  await expect(row).toHaveCount(0);
  await expect(view('Archived (0)')).toBeVisible();
});

test('Archived: a large diff and its cost stay inside the row, beside the actions', async () => {
  const projects = (await invoke('projects.list')) as Array<{ id: string; name: string }>;
  await spawn(projects.find((p) => p.name === SHOP)!.id, LARGE, 'Say hello', 'has-question');
  const large = async () => (await agents()).find((a) => a.title === LARGE)!;
  const { id, worktreePath } = await large();
  // 24 files, +1520 and −340: git counts the emptied file and 23 new ones.
  writeFileSync(join(worktreePath!, 'prices.csv'), '');
  for (let i = 0; i < 23; i++) writeFileSync(join(worktreePath!, `prices-${i}.csv`), 'new\n'.repeat(i ? 66 : 68));
  await expect.poll(async () => (await large()).diff, { timeout: 15_000 }).toEqual({ files: 24, additions: 1520, deletions: 340 });
  await invoke('agents.archive', { agentId: id });
  await toastsGone();
  await view('Archived (1)').tap();

  const row = card(LARGE);
  for (const size of [SMALL_PHONE, PHONE]) {
    await resize(size);
    for (const text of ['+1520', '−340', /24 files/, /\$\d/]) await expect(row.getByText(text).last()).toBeVisible();
    await phoneShot(page, AREA, 'archived-large-diff');
    await expectInsideRow(row);
    await expectInReach(main());
    const [changes, actions] = await Promise.all([row.getByText('−340').boundingBox(), row.getByRole('button', { name: `Actions for ${LARGE}` }).boundingBox()]);
    expect(changes!.x).toBeGreaterThanOrEqual(actions!.x + actions!.width);
  }
  expect(ctx.consoleErrors).toEqual([]);
});
