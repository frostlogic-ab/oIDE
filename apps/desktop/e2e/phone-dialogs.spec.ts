import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { TIP_IDS } from '@oide/protocol';
import { gitIn, invoker, type Invoke } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, goToScreen, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * New project, the server's folder picker and questions, Research, What's new, the shortcuts and the teaching tips on a
 * phone (wiki new-project.md and web-mode.md, "On a phone"), by tapping only, also with the keyboard open. The built web
 * server in a real browser; `gh` is a script that lists repositories, and git takes github.com from a local folder.
 */

const PHONES = [
  { width: 390, height: 844 },
  { width: 360, height: 800 },
];
/** The phone with the on-screen keyboard open. */
const shortOf = (p: { width: number }) => ({ width: p.width, height: 420 });
const AREA = 'dialogs';

const DEEP = ['clients', 'northwind-traders-international', 'storefront-with-a-long-name-for-its-checkout'];

let root: string;
let ctx: LaunchedWebApp;
let page: Page;
let invoke: Invoke;
/** Takes a clone's first request and never answers: the clone runs until it is cancelled. */
let stalled: Server;

test.describe.configure({ mode: 'serial', timeout: 90_000 });

function makeRepo(path: string, files: Record<string, string> = { 'README.md': '# fixture\n' }): void {
  mkdirSync(path, { recursive: true });
  const git = gitIn(path);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'oIDE E2E');
  git('config', 'user.email', 'e2e@oide.invalid');
  git('config', 'commit.gpgsign', 'false');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(path, name, '..'), { recursive: true });
    writeFileSync(join(path, name), text);
  }
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
}

const checksFile = JSON.stringify({
  version: 1,
  checks: Array.from({ length: 14 }, (_, i) => ({
    id: `check-${i}`,
    name: `Check number ${i + 1}`,
    command: `pnpm --filter @northwind/package-${i + 1} run test -- --reporter=verbose --coverage --config config/vitest.config.ts`,
    timeoutSec: 600,
  })),
});

test.beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'oide-e2e-dialogs-')));
  const code = join(root, 'code');
  for (const phone of PHONES) makeRepo(join(code, ...DEEP, `shop-${phone.width}`), { 'README.md': '# shop\n', '.oide/checks.json': checksFile });
  for (let i = 0; i < 30; i++) mkdirSync(join(code, `project-${String(i + 1).padStart(2, '0')}`));

  const remote = join(root, 'remote', 'octo');
  for (const phone of PHONES) makeRepo(join(remote, `alpha-${phone.width}.git`));
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  mkdirSync(home);
  mkdirSync(bin);
  writeFileSync(
    join(home, '.gitconfig'),
    `[user]\n\tname = oIDE E2E\n\temail = e2e@oide.invalid\n[commit]\n\tgpgsign = false\n[url "file://${join(root, 'remote')}/"]\n\tinsteadOf = https://github.com/\n[protocol "file"]\n\tallow = always\n`,
  );
  const repos = [
    ...PHONES.map((p) => ({ nameWithOwner: `octo/alpha-${p.width}`, description: 'The first one', isPrivate: false })),
    { nameWithOwner: 'octo/a-repository-with-quite-a-long-name-of-its-own', description: 'Its description is long too, and says what the repository is for in one sentence', isPrivate: true },
    ...Array.from({ length: 12 }, (_, i) => ({ nameWithOwner: `octo/service-${i + 1}`, description: `Service number ${i + 1}`, isPrivate: i % 3 === 0 })),
  ].map((r) => ({ ...r, url: `https://github.com/${r.nameWithOwner}`, sshUrl: `git@github.com:${r.nameWithOwner}.git` }));
  writeFileSync(join(root, 'repos.json'), JSON.stringify(repos));
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\ncase "$1 $2" in\n  "repo list") cat "${join(root, 'repos.json')}" ;;\n  "config get") echo https ;;\n  "--version "*) echo "gh version 2.60.0" ;;\nesac\n`);
  chmodSync(join(bin, 'gh'), 0o755);

  stalled = createServer(() => undefined);
  await new Promise<void>((done) => stalled.listen(0, '127.0.0.1', done));

  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: code, OIDE_WEB_START_PATH: code, HOME: home, XDG_CONFIG_HOME: home, PATH: `${bin}:${process.env.PATH}` }, { phone: true });
  use();
});
test.afterAll(async () => {
  await ctx?.close();
  stalled?.closeAllConnections();
  stalled?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

function use(): void {
  page = ctx.page;
  page.setDefaultTimeout(10_000);
  invoke = invoker(page);
}

const newProject = () => page.getByRole('dialog', { name: 'New project' });
const picker = () => page.getByRole('dialog', { name: /^(Open a project folder|Choose where)/ });
const trust = () => page.getByRole('dialog', { name: /[Tt]rust/ });
const row = (name: string) => picker().getByRole('list', { name: 'Folder contents' }).getByRole('button', { name, exact: true });
const inView = (l: Locator) => expect(l).toBeInViewport({ ratio: 1 });

/** Through the command bar, from Agents: on a phone Settings, where an added project ends, has no button for it. */
async function runCommand(command: string): Promise<void> {
  await goToScreen(page, 'Agents');
  await page.getByRole('banner').locator('button[aria-keyshortcuts]').first().tap();
  await page.locator('input[role="combobox"]').fill(command);
  await page.getByRole('option', { name: new RegExp(command) }).first().tap();
}

async function openNewProject(tab: 'Open folder' | 'Clone repository' | 'New repository'): Promise<void> {
  const command = { 'Open folder': 'Open project folder', 'Clone repository': 'Clone repository', 'New repository': 'New repository' }[tab];
  await runCommand(command);
  await expect(newProject().getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
}

/** An added project goes on to its settings, with its setup list in view. */
async function expectSetupList(name: string, shot?: string): Promise<void> {
  const list = page.getByRole('region', { name: `Set up ${name}` });
  await expect(list.getByRole('heading', { name: `Set up ${name}` })).toBeInViewport({ ratio: 1 });
  await expect(page.locator('[id^="settings-project-setup-"]:focus')).toContainText(`Set up ${name}`);
  if (shot) {
    await expectInReach(page);
    await phoneShot(page, AREA, shot);
  }
}

/** No row, field or button of the dialog is under finger size. */
async function expectAllFingerSize(dialog: Locator): Promise<void> {
  for (const b of await dialog.locator('button:visible, input:not([type="checkbox"]):not([type="radio"]):visible').all()) await expectFingerSize(b);
}

/** The question's button waits until its text was read to the end. */
async function readToTheEnd(dialog: Locator, confirm: Locator): Promise<void> {
  const readOn = dialog.getByRole('button', { name: 'Read on' });
  for (let i = 0; i < 40 && (await readOn.isVisible()); i++) {
    await expect(confirm).toBeDisabled();
    await readOn.tap();
    await page.waitForTimeout(400);
  }
  await expect(readOn).toHaveCount(0);
  await expect(confirm).toBeEnabled();
  await inView(confirm);
}

for (const phone of PHONES) {
  const short = shortOf(phone);

  test.describe(`${phone.width}px wide`, () => {
    test.beforeAll(() => page.setViewportSize(phone));

    test('a folder three levels deep is opened and trusted, in a short window too', async () => {
      await openNewProject('Open folder');
      await expectInReach(newProject());
      for (const tab of await newProject().getByRole('tab').all()) await inView(tab);
      await phoneShot(page, AREA, 'new-project-open');
      await newProject().getByRole('button', { name: 'Choose folder…' }).tap();
      await expect(row('clients')).toBeVisible();
      const select = picker().getByRole('button', { name: 'Select this folder' });
      await expectInReach(picker());
      await expectFieldText(picker());
      await expectAllFingerSize(picker().locator('form'));
      await expectFingerSize(row('clients'));
      await row('project-30').scrollIntoViewIfNeeded();
      await phoneShot(page, AREA, 'picker');

      const place = await select.boundingBox();
      await row('clients').tap();
      await row(DEEP[1]!).tap();
      expect(await select.boundingBox(), 'the button stays where it was').toEqual(place);
      await page.setViewportSize(short);
      await inView(select);
      await row(DEEP[2]!).tap();
      await expect(row(`shop-${phone.width}`)).toBeVisible();
      const path = join(root, 'code', ...DEEP);
      await expect(picker().getByTestId('picker-path')).toHaveText(path);
      await picker().getByLabel('Path').tap();
      await inView(select);
      await inView(picker().getByTestId('picker-path'));
      await inView(picker().getByLabel('Path'));
      await phoneShot(page, AREA, 'picker-short');
      await row(`shop-${phone.width}`).tap();
      await expect(picker().getByTestId('picker-path')).toHaveText(join(path, `shop-${phone.width}`));
      await inView(select);
      await select.tap();

      const yes = trust().getByRole('button', { name: 'Trust project' });
      await expect(yes).toBeVisible();
      await inView(yes);
      await phoneShot(page, AREA, 'trust-short');
      await page.setViewportSize(phone);
      await phoneShot(page, AREA, 'trust');
      await page.setViewportSize(short);
      await expectInReach(trust());
      await readToTheEnd(trust(), yes);
      await yes.tap();
      await expect(newProject()).toHaveCount(0);
      await page.setViewportSize(phone);
      await expectSetupList(`shop-${phone.width}`, 'added');
      expect((await invoke('projects.list', undefined)) as Array<{ name: string; trusted: boolean }>).toContainEqual(expect.objectContaining({ name: `shop-${phone.width}`, trusted: true }));
    });

    test("a project's checks can be read to the end before they are accepted", async () => {
      const project = ((await invoke('projects.list', undefined)) as Array<{ id: string; name: string }>).find((p) => p.name === `shop-${phone.width}`)!;
      const { hash } = (await invoke('checks.forProject', { projectId: project.id })) as { hash: string };
      const accepted = invoke('checks.accept', { projectId: project.id, hash });
      const dialog = page.getByRole('dialog', { name: /Run these checks/ });
      const accept = dialog.getByRole('button', { name: 'Accept checks' });
      await expect(dialog.getByRole('button', { name: 'Read on' })).toBeVisible();
      await expect(accept).toBeDisabled();
      await inView(dialog.getByRole('button', { name: 'Cancel' }));
      await phoneShot(page, AREA, 'checks');
      await page.setViewportSize(short);
      await readToTheEnd(dialog, accept);
      await phoneShot(page, AREA, 'checks-end-short');
      await page.setViewportSize(phone);
      await accept.tap();
      await accepted;
    });

    test('a repository is picked and cloned, and a clone that hangs is cancelled', async () => {
      await openNewProject('Clone repository');
      const repo = newProject().getByRole('button', { name: new RegExp(`octo/alpha-${phone.width}`) });
      await expect(repo).toBeVisible();
      await expectInReach(newProject());
      await expectFieldText(newProject());
      await expectAllFingerSize(newProject().getByRole('listitem'));
      await phoneShot(page, AREA, 'clone');

      await page.setViewportSize(short);
      const clone = newProject().getByRole('button', { name: 'Clone', exact: true });
      await inView(clone);
      const address = newProject().getByLabel('Repository', { exact: true });
      await address.fill(`http://127.0.0.1:${(stalled.address() as AddressInfo).port}/octo/stalled.git`);
      await newProject().getByRole('button', { name: 'Choose…' }).tap();
      await picker().getByRole('button', { name: 'Select this folder' }).tap();
      await expect(clone).toBeEnabled();
      const folder = newProject().getByLabel('Folder name');
      await folder.focus();
      expect((await folder.boundingBox())!.y + 44, 'not under the buttons').toBeLessThanOrEqual((await clone.boundingBox())!.y);
      await phoneShot(page, AREA, 'clone-short');
      await clone.tap();
      const cancel = newProject().getByRole('button', { name: 'Cancel clone' });
      await inView(cancel);
      await inView(newProject().getByRole('progressbar'));
      await phoneShot(page, AREA, 'clone-progress-short');
      await page.setViewportSize(phone);
      await phoneShot(page, AREA, 'clone-progress');
      await page.setViewportSize(short);
      await cancel.tap();
      await expect(newProject().getByRole('alert')).toContainText('Clone cancelled');
      await inView(newProject().getByRole('alert'));

      await repo.tap();
      await expect(address).toHaveValue(`https://github.com/octo/alpha-${phone.width}.git`);
      await clone.tap();
      const yes = trust().getByRole('button', { name: 'Trust project' });
      await expect(yes).toBeVisible();
      await readToTheEnd(trust(), yes);
      await yes.tap();
      await expect(newProject()).toHaveCount(0);
      expect(existsSync(join(root, 'code', `alpha-${phone.width}`, 'README.md'))).toBe(true);
      await page.setViewportSize(phone);
      await expectSetupList(`alpha-${phone.width}`);
    });

    test('a new repository is created, in a short window too', async () => {
      await openNewProject('New repository');
      await expectInReach(newProject());
      await expectFieldText(newProject());
      await newProject().getByLabel('Name', { exact: true }).fill(`fresh-${phone.width}`);
      await phoneShot(page, AREA, 'create');
      await page.setViewportSize(short);
      const create = newProject().getByRole('button', { name: 'Create repository' });
      await inView(create);
      await phoneShot(page, AREA, 'create-short');
      await create.tap();
      await expect(newProject()).toHaveCount(0);
      expect(existsSync(join(root, 'code', `fresh-${phone.width}`, '.git'))).toBe(true);
      await page.setViewportSize(phone);
      await expectSetupList(`fresh-${phone.width}`);
    });

    test('Research and the shortcuts fit', async () => {
      await runCommand('Research');
      const research = page.getByRole('dialog', { name: 'Research with an agent' });
      await expect(research).toBeVisible();
      await expectInReach(research);
      await expectFieldText(research);
      await expect(research).not.toContainText('Enter starts');
      for (const radio of await research.getByRole('radio').all()) await expectFingerSize(radio);
      await research.evaluate((el) => el.querySelectorAll('*').forEach((c) => (c.scrollTop = 0)));
      await phoneShot(page, AREA, 'research');
      await page.setViewportSize(short);
      await inView(research.getByRole('button', { name: 'Start research' }));
      await expectInReach(research);
      await page.setViewportSize(phone);
      await research.getByRole('button', { name: 'Cancel' }).tap();

      await runCommand('Keyboard shortcuts');
      const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
      await expect(shortcuts.getByText(/^Shortcuts need a hardware keyboard/)).toBeInViewport({ ratio: 1 });
      await expect(shortcuts.getByRole('searchbox')).not.toBeFocused();
      await expectInReach(shortcuts);
      const cut = await shortcuts.locator('kbd').evaluateAll((keys) => keys.filter((k) => k.getBoundingClientRect().right > window.innerWidth - 8).length);
      expect(cut, 'keys cut off').toBe(0);
      await phoneShot(page, AREA, 'shortcuts');
      await shortcuts.getByRole('button', { name: 'Close' }).tap();
    });
  });
}

test('at 1280px with a mouse the folder picker keeps its path row and its list off the edges', async () => {
  const context = await page.context().browser()!.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const wide = await context.newPage();
    wide.setDefaultTimeout(10_000);
    // Connected to the event stream: the server asks its dialogs only of connected tabs.
    await Promise.all([wide.waitForResponse((r) => r.url().includes('/_oide/events')), wide.goto(ctx.url)]);
    await wide.getByRole('banner').locator('button[aria-keyshortcuts]').first().click();
    await wide.locator('input[role="combobox"]').fill('Open project folder');
    await wide.getByRole('option', { name: /Open project folder/ }).first().click();
    await wide.getByRole('dialog', { name: 'New project' }).getByRole('button', { name: 'Choose folder…' }).click();
    const dialog = wide.getByRole('dialog', { name: /^Open a project folder/ });
    const list = dialog.getByRole('list', { name: 'Folder contents' });
    await expect(list.getByRole('button', { name: 'clients', exact: true })).toBeVisible();

    const box = async (l: Locator) => (await l.boundingBox())!;
    const [outer, up, go, rows, description] = [
      await box(dialog),
      await box(dialog.getByRole('button', { name: 'Up one folder' })),
      await box(dialog.getByRole('button', { name: 'Go', exact: true })),
      await box(list),
      await box(dialog.getByText('Folders and files on the oIDE server.')),
    ];
    // Inside the dialog's own 1px border.
    const left = outer.x + 1;
    const right = outer.x + outer.width - 1;
    expect(up.x - left, 'Up one folder, from the left').toBeCloseTo(20, 0);
    expect(right - (go.x + go.width), 'Go, from the right').toBeCloseTo(20, 0);
    expect(rows.x - left, 'the list, from the left').toBeCloseTo(20, 0);
    expect(right - (rows.x + rows.width), 'the list, from the right').toBeCloseTo(20, 0);
    expect(go.y - (description.y + description.height), 'the path row, under the description').toBeGreaterThanOrEqual(8);
    await phoneShot(wide, AREA, 'picker-wide');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("What's new fits, and scrolls as one", async () => {
  const running = (JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8')) as { version: string }).version;
  const db = new DatabaseSync(join(ctx.userData, 'oide.db'));
  db.prepare(`UPDATE ui_state SET data = ? WHERE key = 'whats-new.last-version'`).run(JSON.stringify('0.9.0'));
  db.close();
  await ctx.restart();
  use();
  const dialog = page.getByRole('dialog', { name: new RegExp(`^What’s new in oIDE ${running}`) });
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  for (const phone of [...PHONES, ...PHONES.map(shortOf)]) {
    await page.setViewportSize(phone);
    await inView(dialog.getByRole('button', { name: 'Got it' }));
    await inView(dialog.getByRole('button', { name: 'Close' }));
    const wide = await page.getByTestId('whats-new').evaluate((el) => [...el.querySelectorAll('*')].filter((c) => c.getBoundingClientRect().right > window.innerWidth - 8).map((c) => c.outerHTML.slice(0, 80)));
    expect(wide, 'cut off at the right').toEqual([]);
    await phoneShot(page, AREA, 'whats-new');
  }
  await page.setViewportSize(PHONES[0]!);
  await dialog.getByRole('button', { name: 'Got it' }).tap();
  await expect(dialog).toHaveCount(0);
});

test('the tips a phone shows fit it, stand beside what they point at and speak of tapping', async () => {
  const shown = new Set<string>();
  /** The tip on screen now, checked at both sizes and closed. False when none comes. */
  const checkTip = async (): Promise<boolean> => {
    const tip = page.locator('[role="dialog"][data-placement]');
    if (!(await tip.waitFor({ timeout: 4_000 }).then(() => true, () => false))) return false;
    const title = (await tip.getByRole('heading').textContent())!;
    for (const phone of PHONES) {
      await page.setViewportSize(phone);
      await page.waitForTimeout(700);
      const box = (await tip.boundingBox())!;
      expect(box.x, title).toBeGreaterThanOrEqual(8);
      expect(box.y, title).toBeGreaterThanOrEqual(8);
      expect(box.x + box.width, title).toBeLessThanOrEqual(phone.width - 8);
      expect(box.y + box.height, title).toBeLessThanOrEqual(phone.height - 8);
      await phoneShot(page, AREA, `tip-${title.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-$/, '')}`);
    }
    expect(await tip.textContent(), title).not.toMatch(/\bclick|hover|press [A-Z?]\b|ctrl|⌘|right-click|from the keyboard|\bdrop\b/i);
    shown.add(title);
    await tip.getByRole('button', { name: 'Got it' }).tap();
    return true;
  };
  await invoke('settings.update', { patch: { ui: { tipsSeen: [] } } });
  await goToScreen(page, 'Agents');
  while (await checkTip());
  for (const name of ['Artifacts', 'Source control', 'Files', 'Marketplace']) {
    await goToScreen(page, name);
    while (await checkTip());
  }
  await goToScreen(page, 'Agents');
  await page.getByRole('main').getByRole('button', { name: /^Spawn agent/ }).first().tap();
  while (await checkTip());
  expect([...shown]).toEqual(expect.arrayContaining(['Make oIDE yours', 'One box for everything', 'Give it what it needs', 'Where the agent works', 'Need to look something up?']));
  await invoke('settings.update', { patch: { ui: { tipsSeen: [...TIP_IDS] } } });
  expect(ctx.consoleErrors).toEqual([]);
});
