import { expect, test, type Locator, type Page } from '@playwright/test';
import type { ArtifactFolders, ArtifactMeta } from '@oide/protocol';
import { invoker, primaryNav } from './autopilot-setup';
import { expectFieldText, expectFingerSize, expectInReach, middleOf, phoneShot, touch } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Artifacts on a phone (screen-artifacts.md › On a phone), by finger only: a tap opens an artifact or a folder, "…" has the
 * menu and Details, Select picks several, and a file of the phone becomes an artifact. The built web server in a real
 * browser at 390 × 844 and 360 × 800. With a mouse at 1280px a click still selects and a double click opens.
 */

const SIZES = [
  { width: 390, height: 844 },
  { width: 360, height: 800 },
];
const AREA = 'artifacts';

test.describe.configure({ timeout: 90_000 });

const main = (page: Page) => page.getByRole('main');
const grid = (page: Page) => page.getByRole('tabpanel', { name: 'Artifacts' });
const card = (page: Page, title: string) => grid(page).locator('button[aria-pressed]').filter({ hasText: title });
const more = (page: Page, title: string) => grid(page).getByRole('button', { name: `Actions for ${title}`, exact: true });
const item = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });
const bar = (page: Page) => main(page).getByRole('group', { name: 'Selection' });
/** Picks from the "…" beside the search field. */
async function fromMore(page: Page, name: string): Promise<void> {
  await main(page).getByRole('button', { name: 'More actions', exact: true }).tap();
  await page.getByRole('menu', { name: 'More actions' }).getByRole('menuitem', { name, exact: true }).tap();
}
const heading = (page: Page) => main(page).getByRole('heading', { name: 'Artifacts', level: 1 });

/** The library: a doc, a design, a board, two more docs, and two folders. */
async function fill(page: Page): Promise<void> {
  const invoke = invoker(page);
  const make = (title: string, kind: string, content?: string) => invoke('artifacts.create', { title, kind, location: 'app-data', ...(content ? { content } : {}) });
  await make('Release notes', 'doc', '# Release notes\n\nWhat changed.');
  await make('Pricing page', 'design', '<!doctype html><title>Pricing</title><h1>Pricing</h1>');
  await make('Sprint board', 'board');
  await make('Meeting notes', 'doc', '# Meeting');
  await make('A document with a title that is much too long for the width of a phone', 'doc', '# Long');
  await invoke('artifacts.folderCreate', { name: 'Clients' });
  await invoke('artifacts.folderCreate', { name: 'Archive' });
}

const goToArtifacts = async (page: Page) => {
  await primaryNav(page).getByRole('button', { name: 'Artifacts' }).or(primaryNav(page).getByRole('link', { name: 'Artifacts' })).first().click();
  await expect(card(page, 'Release notes')).toBeVisible();
};

/** Where an artifact is filed, by folder name (null: the root). */
async function folderOf(page: Page, title: string): Promise<string | null> {
  const invoke = invoker(page);
  const list = (await invoke('artifacts.list', {})) as ArtifactMeta[];
  const lib = (await invoke('artifacts.folders', {})) as ArtifactFolders;
  const at = lib.placement[list.find((a) => a.title === title)!.id];
  return lib.folders.find((f) => f.id === at)?.name ?? null;
}

async function pickFolder(page: Page, name: string): Promise<void> {
  const dialog = page.getByRole('dialog');
  const option = dialog.getByRole('option', { name, exact: true });
  await expectFingerSize(option);
  await option.tap();
  await dialog.getByRole('button', { name: 'Move', exact: true }).tap();
  await expect(dialog).toHaveCount(0);
}

for (const size of SIZES) {
  test.describe(`${size.width} × ${size.height}`, () => {
    let ctx: LaunchedWebApp;
    let page: Page;

    test.beforeAll(async () => {
      ctx = await launchWebApp({}, { phone: true });
      page = ctx.page;
      page.setDefaultTimeout(15_000);
      await page.setViewportSize(size);
      await fill(page);
      await goToArtifacts(page);
    });
    test.afterAll(() => ctx?.close());

    test('everything is in reach and finger-sized, and one tap opens a doc, a design, a board and a folder', async () => {
      await expectInReach(main(page));
      await expectFieldText(main(page));
      // The first artifact starts in the upper half of the screen, the folders above it aside.
      const folders = (await grid(page).getByRole('group', { name: 'Folders' }).boundingBox())!;
      const first = (await grid(page).locator('button[aria-pressed]').filter({ hasText: 'A document with a title' }).boundingBox())!;
      expect(first.y).toBeGreaterThan(folders.y + folders.height);
      expect(first.y - folders.height, 'where the first artifact starts').toBeLessThan(size.height / 2);

      const filter = main(page).getByRole('button', { name: 'Filter', exact: true });
      await expect(main(page).getByLabel('Project')).toHaveCount(0);
      await filter.tap();
      await expectInReach(main(page));
      await expectFieldText(main(page));
      for (const name of ['Project', 'Sort']) await expectFingerSize(main(page).getByLabel(name));
      await phoneShot(page, AREA, '1-filter');
      await filter.tap();
      await expect(main(page).getByLabel('Project')).toHaveCount(0);

      await main(page).getByRole('button', { name: 'More actions', exact: true }).tap();
      const actions = page.getByRole('menu', { name: 'More actions' });
      for (const name of ['New folder', 'Research…', 'Select']) await expectFingerSize(actions.getByRole('menuitem', { name, exact: true }));
      await expectInReach(actions);
      await phoneShot(page, AREA, '1-more');
      await page.keyboard.press('Escape');
      const controls: Locator[] = [
        main(page).getByRole('tab', { name: /^All/ }),
        main(page).getByRole('tab', { name: /^Boards/ }),
        filter,
        main(page).getByLabel('Search artifacts'),
        main(page).getByRole('button', { name: 'More actions', exact: true }),
        main(page).getByRole('button', { name: '+ New artifact' }),
        more(page, 'Release notes'),
        more(page, 'the folder Clients'),
      ];
      for (const c of controls) await expectFingerSize(c);
      // Main itself does not scroll sideways.
      expect(await main(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      await main(page).evaluate((el) => (el.scrollTop = 0));
      await main(page).getByRole('tablist', { name: 'Type' }).evaluate((el) => (el.scrollLeft = 0));
      await phoneShot(page, AREA, '1-grid');

      for (const title of ['Release notes', 'Pricing page', 'Sprint board']) {
        await card(page, title).tap();
        // Its title is there but may have no width left beside a design's actions: how an open artifact fits a phone is the viewer's.
        await expect(page.getByTestId('artifact-header').getByRole('heading', { name: title, includeHidden: true })).toBeAttached();
        await page.getByTestId('artifact-header').getByRole('button', { name: 'Artifacts', exact: true }).tap();
        await expect(heading(page)).toBeVisible();
      }

      await grid(page).getByRole('button', { name: /^Clients, folder/ }).tap();
      const path = page.getByRole('navigation', { name: 'Folder' });
      await expect(path.getByRole('button', { name: 'Clients' })).toHaveAttribute('aria-current', 'page');
      await expect(main(page).getByText('This folder is empty.')).toBeVisible();
      await expectFingerSize(path.getByRole('button', { name: 'Artifacts' }));
      await path.getByRole('button', { name: 'Artifacts' }).tap();
      await expect(card(page, 'Release notes')).toBeVisible();
    });

    test('"…" renames, moves, gives to an agent and deletes; Details is a sheet with the history', async () => {
      await more(page, 'Meeting notes').tap();
      const menu = page.getByRole('menu', { name: 'Actions for Meeting notes' });
      for (const name of ['Open', 'Details', 'Give to an agent…', 'Move to folder…', 'Copy artifact id']) await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible();
      await expectInReach(menu);
      await phoneShot(page, AREA, '2-menu');

      await menu.getByRole('menuitem', { name: /^Rename/ }).tap();
      const rename = page.getByRole('dialog', { name: 'Rename Meeting notes' });
      await rename.getByLabel('Title').fill('Weekly notes');
      await rename.getByRole('button', { name: 'Rename', exact: true }).tap();
      await expect(card(page, 'Weekly notes')).toBeVisible();

      await more(page, 'Weekly notes').tap();
      await item(page, 'Move to folder…').tap();
      await pickFolder(page, 'Archive');
      await expect(card(page, 'Weekly notes')).toHaveCount(0);
      expect(await folderOf(page, 'Weekly notes')).toBe('Archive');

      await more(page, 'Release notes').tap();
      await item(page, 'Details').tap();
      const sheet = page.getByRole('dialog', { name: 'Details' });
      await expect(sheet.getByRole('heading', { name: 'Release notes', level: 2 })).toBeVisible();
      await expect(sheet.getByRole('button', { name: 'Open', exact: true })).toBeVisible();
      await expect(sheet.getByRole('button', { name: /^v1 / })).toBeAttached();
      await expectInReach(sheet);
      await phoneShot(page, AREA, '3-details');
      await sheet.getByRole('button', { name: /^v1 / }).scrollIntoViewIfNeeded();
      await expect(sheet.getByRole('heading', { name: 'History' })).toBeInViewport();
      await page.goBack();
      await expect(sheet).toHaveCount(0);
      await expect(heading(page)).toBeVisible();

      await more(page, 'Release notes').tap();
      await item(page, 'Give to an agent…').tap();
      const spawn = page.getByRole('dialog').filter({ hasText: 'Release notes' });
      await expect(spawn).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      await more(page, 'the folder Clients').tap();
      await page.getByRole('menuitem', { name: /^Rename/ }).tap();
      await page.getByLabel('Folder name').fill('Customers');
      await page.getByLabel('Folder name').press('Enter');
      await expect(grid(page).getByRole('button', { name: /^Customers, folder/ })).toBeVisible();

      await more(page, 'Sprint board').tap();
      await page.getByRole('menuitem', { name: /^Delete/ }).tap();
      await page.getByRole('dialog', { name: 'Delete Sprint board?' }).getByRole('button', { name: 'Delete', exact: true }).tap();
      await expect(card(page, 'Sprint board')).toHaveCount(0);
    });

    test('Select picks three by tapping and moves them; Back and Done end it', async () => {
      const long = 'A document with a title that is much too long for the width of a phone';
      await fromMore(page, 'Select');
      await expect(bar(page).getByRole('button', { name: 'Move to folder…' })).toBeDisabled();
      const names = ['Release notes', 'Pricing page', long];
      for (const [i, name] of names.entries()) {
        await card(page, name).tap();
        await expect(card(page, name)).toHaveAttribute('aria-pressed', 'true');
        await expect(bar(page).getByRole('status')).toHaveText(`${i + 1} artifact${i ? 's' : ''} selected`);
      }
      // A long press opens no menu over the selection and picks nothing.
      await touch(page, await middleOf(card(page, long)), { holdMs: 700 });
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(bar(page).getByRole('status')).toHaveText('3 artifacts selected');

      await expect(bar(page)).toBeInViewport({ ratio: 1 });
      for (const b of await bar(page).getByRole('button').all()) await expectFingerSize(b);
      // The bar lies on the bottom edge of the grid's box.
      const [b, m] = [(await bar(page).boundingBox())!, (await main(page).boundingBox())!];
      expect(Math.abs(b.y + b.height - (m.y + m.height))).toBeLessThanOrEqual(1);
      await expectInReach(main(page));
      // A toast (the delete's, from just before) lies above the bar, not on its buttons.
      for (const toast of await page.getByTestId('toasts').getByRole('status').all()) {
        const t = await toast.boundingBox();
        if (t) expect(t.y + t.height).toBeLessThanOrEqual(b.y);
      }
      await phoneShot(page, AREA, '4-selecting');

      await bar(page).getByRole('button', { name: 'Move to folder…' }).tap();
      await pickFolder(page, 'Archive');
      for (const name of names) expect(await folderOf(page, name)).toBe('Archive');
      await expect(bar(page)).toHaveCount(0);

      await fromMore(page, 'Select');
      await expect(bar(page)).toBeVisible();
      // The entry Back takes away is added just after the bar shows (lib/backStep.ts); no finger is that quick.
      await expect.poll(() => page.evaluate(() => (window.history.state as { oideBackSteps?: number } | null)?.oideBackSteps)).toBe(1);
      await page.goBack();
      await expect(bar(page)).toHaveCount(0);
      await fromMore(page, 'Select');
      await bar(page).getByRole('button', { name: 'Done' }).tap();
      await expect(bar(page)).toHaveCount(0);

      // Search results filed in a folder, from the root.
      const search = main(page).getByLabel('Search artifacts');
      await search.fill('notes');
      await expect(card(page, 'Weekly notes')).toBeVisible();
      await fromMore(page, 'Select');
      for (const name of ['Release notes', 'Weekly notes']) await card(page, name).tap();
      await expect(bar(page).getByRole('status')).toHaveText('2 artifacts selected');
      await bar(page).getByRole('button', { name: 'Move to folder…' }).tap();
      await pickFolder(page, 'Customers');
      for (const name of ['Release notes', 'Weekly notes']) expect(await folderOf(page, name)).toBe('Customers');
      await search.fill('');
      await expect(grid(page).getByRole('button', { name: /^Customers, folder/ })).toBeVisible();
    });

    test('New artifact and Import fit; a file of the phone becomes an artifact, one too large or not allowed says why', async () => {
      await main(page).getByRole('button', { name: '+ New artifact' }).tap();
      const dialog = page.getByRole('dialog', { name: 'New artifact' });
      await expect(dialog.getByRole('textbox', { name: 'Title' })).toBeVisible();
      await expectInReach(dialog);
      await expectFieldText(dialog);
      await phoneShot(page, AREA, '5-new');

      await dialog.getByRole('button', { name: 'Files', exact: true }).tap();
      const mine = dialog.getByRole('button', { name: 'Files from this device…' });
      await expectFingerSize(mine);
      await expect(dialog.getByRole('button', { name: 'Files on the server…' })).toBeVisible();
      const [t, k] = [(await dialog.getByLabel('Title (optional)').boundingBox())!, (await dialog.getByLabel('Kind').boundingBox())!];
      expect(k.y, 'one column').toBeGreaterThan(t.y + t.height);

      const choose = async (files: Array<{ name: string; mimeType: string; buffer: Buffer }>) => {
        const chooser = page.waitForEvent('filechooser');
        await mine.tap();
        await (await chooser).setFiles(files);
      };
      await choose([{ name: 'huge.md', mimeType: 'text/markdown', buffer: Buffer.alloc(10 * 1024 * 1024 + 1, 'a') }]);
      await expect(dialog.getByRole('alert')).toHaveText(/^huge\.md: files can be at most 10 MB/);
      const submit = dialog.getByRole('button', { name: 'Import', exact: true });
      await expect(submit).toBeDisabled();

      await choose([{ name: 'tool.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0, 1, 2, 255]) }]);
      await submit.tap();
      await expect(dialog.getByRole('alert')).toHaveText(/None of the files can open as an artifact/);
      await dialog.getByRole('button', { name: 'Remove tool.bin' }).tap();

      await choose([{ name: 'From my phone.md', mimeType: 'text/markdown', buffer: Buffer.from('# Ideas\n\nWritten on the train.') }]);
      await expect(dialog.getByText('From my phone.md')).toBeVisible();
      await expectInReach(dialog);
      await expectFieldText(dialog);
      await phoneShot(page, AREA, '6-import');
      await submit.tap();
      await expect(dialog).toHaveCount(0);
      await expect(card(page, 'From my phone')).toBeVisible();
      await card(page, 'From my phone').tap();
      await expect(page.getByText('Written on the train.').first()).toBeVisible();
      // The server answers an import it refuses with an error status, which the browser logs; nothing else is logged.
      expect(ctx.consoleErrors.filter((e) => !/Failed to load resource.*_oide\/invoke/.test(e))).toEqual([]);
    });
  });
}

test('with a mouse at 1280px a click selects and a double click opens, with no "…" and no Select', async () => {
  const ctx = await launchWebApp();
  const { page } = ctx;
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await fill(page);
    await goToArtifacts(page);
    await expect(main(page).getByRole('button', { name: 'Select', exact: true })).toHaveCount(0);
    await expect(more(page, 'Release notes')).toHaveCount(0);
    const pane = page.getByRole('complementary', { name: 'Artifact details' });
    await card(page, 'Release notes').click();
    await expect(card(page, 'Release notes')).toHaveAttribute('aria-pressed', 'true');
    await expect(pane.getByRole('heading', { name: 'Release notes', level: 2 })).toBeVisible();
    await expect(heading(page)).toBeVisible();
    const folder = grid(page).getByRole('button', { name: /^Clients, folder/ });
    await folder.click();
    await expect(folder).toHaveAttribute('aria-pressed', 'true');
    await card(page, 'Pricing page').dblclick();
    await expect(page.getByTestId('artifact-header').getByRole('heading', { name: 'Pricing page' })).toBeVisible();
    await page.getByTestId('artifact-header').getByRole('button', { name: 'Artifacts', exact: true }).click();
    await folder.dblclick();
    await expect(main(page).getByText('This folder is empty.')).toBeVisible();
  } finally {
    await ctx.close();
  }
});
