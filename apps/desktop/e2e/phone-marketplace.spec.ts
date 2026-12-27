import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { invoker, makeLineRepo } from './autopilot-setup';
import { mockMarketplace } from './marketplace-mock';
import { expectFieldText, expectFingerSize, expectInReach, goToScreen, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The Marketplace on a phone (wiki screen-marketplace.md › On a phone): search, the category select, the details with
 * their actions in view, consent, a tool's switch and risk label, update, uninstall, and each way of Add custom to its end and
 * to Cancel, also with the keyboard open (420px high). And at 1280px the three columns it always had. The built web
 * server in a real browser; its extensions are the mock library's (marketplace-mock.ts), but for a real folder at the end.
 */

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 360, height: 800 };
const SIZES = [PHONE, SMALL_PHONE];
/** The keyboard is open, or the phone is a small one lying on its side. */
const LOW = 420;
const AREA = 'marketplace';

let root: string;

test.describe.configure({ timeout: 120_000 });
test.beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'oide-e2e-market-'));
  renameSync(makeLineRepo('oide-e2e-market-repo-'), join(root, 'web-shop'));
  // A real extension, for the server's own folder picker.
  const ext = join(root, 'my-linter');
  mkdirSync(join(ext, 'dist'), { recursive: true });
  writeFileSync(join(ext, 'dist/server.js'), '');
  writeFileSync(
    join(ext, 'package.json'),
    JSON.stringify({
      name: 'my-linter',
      version: '0.0.1',
      type: 'module',
      oide: { engine: '^1.0.0', displayName: 'My linter', publisher: 'you', categories: ['agent-tools'], mcpServers: { lint: { command: 'node', args: ['dist/server.js'], tools: { 'lint.run': { risk: 'read', description: 'Run the linter' } } } }, capabilities: { network: [], spawn: false } },
    }),
  );
});
test.afterAll(() => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }));

async function launch(phone: boolean): Promise<LaunchedWebApp> {
  const repo = join(root, 'web-shop');
  const ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: root, OIDE_WEB_START_PATH: repo }, { phone });
  ctx.page.setDefaultTimeout(10_000);
  const opened = invoker(ctx.page)('projects.open', {});
  await ctx.page.getByRole('button', { name: 'Select this folder' }).click();
  await ctx.page.getByRole('button', { name: 'Trust project' }).click();
  expect(await opened).toMatchObject({ trusted: true });
  return ctx;
}

const main = (page: Page) => page.getByRole('main');
const item = (page: Page, name: string) => main(page).getByRole('listitem').getByRole('button', { name: new RegExp(name) });
const category = (page: Page) => main(page).getByRole('combobox', { name: 'Category' });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Extension details' });
const addCustom = (page: Page) => page.getByRole('dialog', { name: 'Add a custom tool' });
const box = async (l: Locator) => (await l.boundingBox())!;

/** The app follows the visible window a moment after it changed (lib/viewport.ts). */
async function resize(page: Page, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size);
  await expect.poll(async () => (await box(page.locator('body > #root'))).height).toBe(size.height);
}

/** Wholly inside the window and on top at its middle: a finger reaches it without scrolling. */
async function expectInView(control: Locator): Promise<void> {
  await expect(control).toBeInViewport({ ratio: 1 });
  expect(await control.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  }), `${control} is on top`).toBe(true);
}

/** Every control of a box can be reached and is 44px high for a finger. */
async function expectFingers(scope: Locator): Promise<void> {
  await expectInReach(scope);
  for (const control of await scope.locator('button:visible:enabled, input:visible:enabled, select:visible').all()) {
    // Clear of the edges of what scrolls: the hit area around a small control must not be cut off there.
    await control.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await expectFingerSize(control);
  }
}

/** The scrolling part of a dialog, scrolled to its end: the last line of its text is in view. */
async function expectReadableToEnd(dialog: Locator, lastLine: Locator): Promise<void> {
  await lastLine.evaluate((el) => {
    let scroller = el.parentElement!;
    while (getComputedStyle(scroller).overflowY === 'visible') scroller = scroller.parentElement!;
    scroller.scrollTop = scroller.scrollHeight;
  });
  await expect(lastLine).toBeInViewport({ ratio: 1 });
  await expectInReach(dialog);
}

/** The picture, from the top of what scrolls and with the picked tab in view. */
async function shoot(page: Page, name: string): Promise<void> {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('main, main *, [role="dialog"], [role="dialog"] *')) if (el.scrollTop || el.scrollLeft) el.scrollTo(0, 0);
    document.querySelector('[role="tab"][aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });
  await phoneShot(page, AREA, name);
}

const CONSENT_END = /No install scripts run\.$/;

test.describe('on a phone', () => {
  let ctx: LaunchedWebApp;
  let page: Page;

  test.beforeAll(async () => {
    ctx = await launch(true);
    page = ctx.page;
  });
  test.afterAll(() => ctx?.close());
  test.beforeEach(async () => {
    // A fresh mock: nothing installed by the test before.
    await page.unroute('**/_oide/invoke');
    await mockMarketplace(page);
    await page.setViewportSize(PHONE);
    await page.reload();
    await goToScreen(page, 'Marketplace');
    await expect(item(page, 'Preview deploys')).toBeVisible();
  });
  test.afterEach(() => expect(ctx.consoleErrors).toEqual([]));

  for (const size of SIZES) {
    test(`search, filter, open, install, switch a tool off, uninstall, at ${size.width}px`, async () => {
      await resize(page, size);
      await expect(page.getByRole('complementary', { name: 'Categories' })).toHaveCount(0);
      // The list has the whole width.
      expect((await box(item(page, 'Preview deploys'))).width).toBeGreaterThan(size.width - 30);
      await expectFingers(main(page));
      await expectFieldText(main(page));
      await shoot(page, '01-list');

      await category(page).selectOption({ label: 'Themes' });
      await expect(item(page, 'Accent themes')).toBeVisible();
      await expect(item(page, 'Preview deploys')).toHaveCount(0);
      await category(page).selectOption({ label: 'Updates · 1' });
      await expect(item(page, 'Playwright runner')).toBeVisible();
      await category(page).selectOption({ label: 'Agent tools' });

      const search = main(page).getByRole('searchbox', { name: 'Search extensions' });
      await search.tap();
      await search.fill('deploys');
      await expect(main(page).getByRole('listitem')).toHaveCount(1);
      await item(page, 'Preview deploys').tap();

      const details = sheet(page);
      const install = details.getByRole('button', { name: 'Install', exact: true });
      await expectInView(install);
      await expectFingers(details);
      await expect(details.getByText('Create a preview deployment')).toBeVisible();
      await shoot(page, '02-details');

      // What the label means, by a tap; the next tap closes it.
      await details.getByRole('button', { name: 'deploy.preview: asks first' }).tap();
      const tip = page.getByRole('tooltip').filter({ hasText: 'permission prompt' }).filter({ visible: true });
      await expect(tip).toBeInViewport({ ratio: 1 });
      await phoneShot(page, AREA, '03-risk-label');
      await details.getByRole('heading', { name: 'Preview deploys' }).tap();
      await expect(tip).toHaveCount(0);

      await install.tap();
      const consent = page.getByRole('dialog', { name: 'Install Preview deploys?' });
      const cancel = consent.getByRole('button', { name: 'Cancel' });
      const confirm = consent.getByRole('button', { name: 'Install' });
      await expect(cancel).toBeFocused();
      for (const text of ['deploy.preview', 'Create a preview deployment', 'deploy.logs', 'Read build logs', 'Network: api.vercel.com', 'Starts processes on this computer', 'This extension is not verified by the marketplace.'])
        await expect(consent.getByText(text)).toBeVisible();
      await expectFingers(consent);
      await shoot(page, '04-consent');
      await resize(page, { width: size.width, height: LOW });
      await expectInView(cancel);
      await expectInView(confirm);
      await expectReadableToEnd(consent, consent.getByText(CONSENT_END));
      await expectInView(cancel);
      await expectInView(confirm);
      await phoneShot(page, AREA, '04-consent-end');
      await resize(page, size);
      await cancel.tap();
      await expect(consent).toHaveCount(0);

      await install.tap();
      await confirm.tap();
      const uninstall = details.getByRole('button', { name: 'Uninstall' });
      await expectInView(uninstall);
      const toast = page.getByText(/^Installed Preview deploys\./);
      await expect(toast).toBeVisible();
      // Above the buttons, not on them.
      expect((await box(toast)).y + (await box(toast)).height).toBeLessThanOrEqual((await box(uninstall)).y);

      const tool = details.getByRole('checkbox', { name: 'Allow deploy.preview' });
      await expect(tool).toBeChecked();
      await tool.tap();
      await expect(tool).not.toBeChecked();
      await expect(details.getByRole('checkbox', { name: 'Allow deploy.logs' })).toBeChecked();
      const all = details.getByRole('checkbox', { name: 'All projects' });
      await details.getByText('All projects').tap();
      await expect(all).not.toBeChecked();
      await expectFingers(details);
      await expectInView(uninstall);
      await shoot(page, '05-details-installed');

      await uninstall.tap();
      const remove = page.getByRole('dialog', { name: 'Uninstall Preview deploys?' });
      await expectFingers(remove);
      await remove.getByRole('button', { name: 'Uninstall' }).tap();
      await expect(remove).toHaveCount(0);
      // Still in the marketplace: its details stay, and it can be installed again.
      await expectInView(install);
      await details.getByRole('button', { name: 'Close' }).tap();
      await expect(details).toHaveCount(0);
    });

    test(`an update asks again, at ${size.width}px`, async () => {
      await resize(page, size);
      await category(page).selectOption({ label: 'Updates · 1' });
      await item(page, 'Playwright runner').tap();
      const details = sheet(page);
      const update = details.getByRole('button', { name: 'Update to 1.3.0' });
      await expectInView(update);
      await expectInView(details.getByRole('button', { name: 'Uninstall' }));
      await expectFingers(details);
      await shoot(page, '06-details-update');
      await resize(page, { width: size.width, height: LOW });
      await expectInView(update);
      await resize(page, size);
      await update.tap();
      const consent = page.getByRole('dialog', { name: 'Update Playwright runner to 1.3.0?' });
      await expect(consent.getByText('e2e.record')).toBeVisible();
      await expect(consent.getByText('network: localhost')).toBeVisible();
      await expectFingers(consent);
      await shoot(page, '07-consent-update');
      await consent.getByRole('button', { name: 'Update' }).tap();
      await expect(consent).toHaveCount(0);
      await expect(update).toHaveCount(0);
      await expect(details.getByRole('checkbox', { name: 'Allow e2e.record' })).toBeChecked();
    });

    test(`every way of Add custom fits, at ${size.width}px and with the keyboard open`, async () => {
      await resize(page, size);
      await main(page).getByRole('button', { name: '+ Add custom' }).tap();
      const dialog = addCustom(page);
      // No field takes the focus by itself: that would open the keyboard over the choice of ways.
      await expect(dialog).toBeFocused();
      const [cancel, close] = [dialog.getByRole('button', { name: 'Cancel' }), dialog.getByRole('button', { name: 'Close' })];
      const note = dialog.getByText(/^Custom tools aren't reviewed/);

      /** The way as it is, tall and low: the footer in view under its note, every control in reach of a finger. */
      const check = async (name: string, primary: string | RegExp) => {
        await shoot(page, name);
        await expectFingers(dialog);
        const run = dialog.getByRole('button', { name: primary, exact: true });
        const [noteBox, runBox, cancelBox] = [await box(note), await box(run), await box(cancel)];
        expect(noteBox.y + noteBox.height).toBeLessThanOrEqual(Math.min(runBox.y, cancelBox.y));
        await resize(page, { width: size.width, height: LOW });
        for (const control of [run, cancel, close]) await expectInView(control);
        await expectInReach(dialog);
        for (const field of await dialog.locator('input:not([type=checkbox]):visible, textarea:visible, select:visible').all()) {
          await field.focus();
          await field.scrollIntoViewIfNeeded();
          // Of the 8-line JSON field a part is enough.
          await expect(field).toBeInViewport({ ratio: (await field.evaluate((el) => el.tagName)) === 'TEXTAREA' ? 0.5 : 0.98 });
          const [f, last] = [await box(field), await box(note)];
          if ((await field.evaluate((el) => el.tagName)) !== 'TEXTAREA') expect(f.y + f.height).toBeLessThanOrEqual(last.y);
        }
        await shoot(page, name);
        await resize(page, size);
      };

      await expectFieldText(dialog);
      await check('10-url', 'Add tool');
      await dialog.getByLabel('MCP server URL').fill('https://mcp.example.com/mcp');
      await dialog.getByRole('button', { name: 'Connect' }).tap();
      await dialog.getByRole('button', { name: 'Use a token instead' }).tap();
      await dialog.getByRole('button', { name: 'What the labels mean' }).scrollIntoViewIfNeeded();
      await dialog.getByRole('button', { name: 'What the labels mean' }).tap();
      await expect(page.getByRole('tooltip').filter({ hasText: 'Runs without asking.' }).filter({ visible: true })).toBeInViewport({ ratio: 1 });
      await expectFieldText(dialog);
      await check('11-url-found', 'Add tool');

      await dialog.getByRole('tab', { name: /^Found on this computer/ }).tap();
      const found = dialog.getByRole('list', { name: 'Found MCP servers' });
      await expect(found.getByText('docker run mcp/postgres postgresql://localhost/billing')).toBeVisible();
      for (const row of await found.getByRole('listitem').all()) expect((await box(row)).width).toBeGreaterThan(size.width - 60);
      await check('12-found', 'Import 0');

      await dialog.getByRole('tab', { name: 'Local command or JSON' }).tap();
      await check('13-command', 'Add tool');
      await dialog.getByRole('radio', { name: 'Paste JSON' }).tap();
      await check('14-json', 'Add tool');

      await dialog.getByRole('tab', { name: 'Extension from folder or git' }).tap();
      await check('15-extension', 'Install extension');
      await dialog.getByRole('button', { name: 'Choose a folder…' }).tap();
      await expect(dialog.getByText('My linter tools')).toBeVisible();
      await check('16-extension-loaded', 'Install extension');

      await cancel.tap();
      await expect(dialog).toHaveCount(0);
      await expect(item(page, 'My linter tools')).toHaveCount(0);
    });
  }

  test('each way of Add custom to its end by touch, in a window 420px high', async () => {
    await resize(page, { width: SMALL_PHONE.width, height: LOW });
    const dialog = addCustom(page);
    const open = async (tab?: RegExp) => {
      await main(page).getByRole('button', { name: '+ Add custom' }).tap();
      if (tab) await dialog.getByRole('tab', { name: tab }).tap();
    };
    /** What was added shows in its details, as beside the list on a desktop. */
    const expectAdded = async (name: string) => {
      await expect(dialog).toHaveCount(0);
      await expect(sheet(page).getByRole('heading', { name })).toBeVisible();
      await sheet(page).getByRole('button', { name: 'Close' }).tap();
      await expect(sheet(page)).toHaveCount(0);
    };

    await open();
    await dialog.getByLabel('MCP server URL').fill('https://mcp.tools.example/mcp');
    await dialog.getByRole('button', { name: 'Connect' }).tap();
    // The rule of one tool: a tap on its label changes it.
    await dialog.getByRole('button', { name: /^alerts\.silence: asks first/ }).tap();
    await expect(dialog.getByRole('button', { name: /^alerts\.silence: read only/ })).toBeVisible();
    await dialog.getByRole('checkbox', { name: 'Allow metrics.export' }).tap();
    await dialog.getByRole('button', { name: 'Add tool' }).tap();
    await expectAdded('Mcp.tools.example');

    await open(/^Found/);
    await dialog.getByRole('checkbox', { name: 'Import notes' }).tap();
    await dialog.getByRole('button', { name: 'Import 1' }).tap();
    await dialog.getByRole('button', { name: 'Done' }).tap();
    await expectAdded('Notes');

    await open(/^Local command/);
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('local-search');
    await dialog.getByRole('textbox', { name: 'Command' }).fill('npx -y @example/search-mcp --root .');
    await dialog.getByLabel('Variable 1 name').fill('SEARCH_API_KEY');
    await dialog.getByLabel('Variable 1 value').fill('s3cret');
    await dialog.getByRole('button', { name: 'Test it' }).tap();
    await expect(dialog.getByRole('checkbox', { name: 'Allow search.query' })).toBeChecked();
    await dialog.getByRole('button', { name: 'Add tool' }).tap();
    await expectAdded('Local search');

    await open(/^Local command/);
    await dialog.getByRole('radio', { name: 'Paste JSON' }).tap();
    await dialog.getByLabel('mcpServers JSON').fill('{ "mcpServers": { "json-search": { "command": "npx", "args": ["x"] } } }');
    await dialog.getByRole('button', { name: 'Add tool' }).tap();
    await expectAdded('Json search');

    await open(/^Extension from/);
    await dialog.getByLabel('Or a git repository').fill('https://github.com/you/your-extension');
    await dialog.getByRole('button', { name: 'Fetch' }).tap();
    await dialog.getByRole('button', { name: 'Install extension' }).tap();
    await expectAdded('your-extension');

    // Removed again: it leaves the list, and no other extension's details take its place.
    await item(page, 'Json search').tap();
    await sheet(page).getByRole('button', { name: 'Remove' }).tap();
    await page.getByRole('dialog', { name: 'Remove Json search?' }).getByRole('button', { name: 'Remove' }).tap();
    await expect(sheet(page)).toHaveCount(0);
    await expect(item(page, 'Json search')).toHaveCount(0);
  });

  test("Edit from the details, and the browser's Back closes only what is on top", async () => {
    await item(page, 'Team wiki').tap();
    await sheet(page).getByRole('button', { name: 'Edit' }).tap();
    const edit = page.getByRole('dialog', { name: 'Edit team-wiki' });
    await expectFingers(edit);
    await page.goBack();
    await expect(edit).toHaveCount(0);
    await expect(sheet(page)).toBeVisible();
    await page.goBack();
    await expect(sheet(page)).toHaveCount(0);
    await expect(item(page, 'Team wiki')).toBeVisible();
  });

  test('the details of another extension start at their top', async () => {
    await resize(page, { width: PHONE.width, height: LOW });
    await item(page, 'Team wiki').tap();
    await sheet(page).getByText(/^Tools marked "asks first" always/).scrollIntoViewIfNeeded();
    await expect(sheet(page).getByRole('heading', { name: 'Team wiki' })).not.toBeInViewport();
    await sheet(page).getByRole('button', { name: 'Close' }).tap();
    await item(page, 'Preview deploys').tap();
    await expect(sheet(page).getByRole('heading', { name: 'Preview deploys' })).toBeInViewport({ ratio: 1 });
  });

  test('an extension from a real folder, through the server\'s folder picker', async () => {
    await page.unroute('**/_oide/invoke');
    await page.reload();
    await goToScreen(page, 'Marketplace');
    await main(page).getByRole('button', { name: '+ Add custom' }).tap();
    const dialog = addCustom(page);
    await dialog.getByRole('tab', { name: /^Extension from/ }).tap();
    await dialog.getByRole('button', { name: 'Choose a folder…' }).tap();
    const picker = page.getByRole('dialog', { name: 'Add an extension from a folder' });
    await picker.getByLabel('Path').fill(join(root, 'my-linter'));
    await picker.getByRole('button', { name: 'Go' }).tap();
    await expect(picker.getByRole('list', { name: 'Folder contents' }).getByRole('button', { name: 'dist' })).toBeVisible();
    await picker.getByRole('button', { name: 'Select this folder' }).tap();
    await expect(dialog.getByText('My linter', { exact: true })).toBeVisible();
    await dialog.getByRole('button', { name: 'Install extension' }).tap();
    // Turning it on asks natively, over the form.
    await page.getByRole('dialog').last().getByRole('button', { name: /^Turn on/ }).tap();
    await expect(sheet(page).getByRole('heading', { name: 'My linter' })).toBeVisible();
    await expectInView(sheet(page).getByRole('button', { name: 'Uninstall' }));
  });
});

test('with a mouse at 1280px: categories, list and details side by side, no phone controls', async () => {
  const ctx = await launch(false);
  const { page } = ctx;
  try {
    await mockMarketplace(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.reload();
    await goToScreen(page, 'Marketplace');
    await item(page, 'Preview deploys').click();
    expect((await box(page.getByRole('complementary', { name: 'Categories' }))).width).toBe(220);
    const details = page.getByRole('complementary', { name: 'Extension details' });
    expect(await box(details)).toMatchObject({ x: 900, width: 380 });
    await expect(category(page)).toHaveCount(0);
    await expect(sheet(page)).toHaveCount(0);
    // The risk is plain text, and Install stands under the description, not at the lower edge.
    await expect(details.getByText('asks first', { exact: true })).toBeVisible();
    await expect(details.getByRole('button', { name: /asks first/ })).toHaveCount(0);
    expect((await box(details.getByRole('button', { name: 'Install' }))).y).toBeLessThan((await box(details.getByRole('heading', { name: 'Tools it gives agents' }))).y);

    await main(page).getByRole('button', { name: '+ Add custom' }).click();
    await expect(addCustom(page).getByLabel('MCP server URL')).toBeFocused();
    expect(await box(addCustom(page))).toMatchObject({ x: 280, y: 56, width: 720 });
    const [note, cancel] = [await box(addCustom(page).getByText(/^Custom tools aren't reviewed/)), await box(addCustom(page).getByRole('button', { name: 'Cancel' }))];
    expect(note.x + note.width).toBeLessThanOrEqual(cancel.x);
    expect(cancel.height).toBe(36);
    expect(ctx.consoleErrors).toEqual([]);
  } finally {
    await ctx.close();
  }
});
