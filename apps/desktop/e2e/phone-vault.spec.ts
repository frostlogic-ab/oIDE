import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectFieldText, expectFingerSize, expectInReach, goToScreen, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The Vault on a phone (wiki screen-vault.md › On a phone), on the built web server: found in More, made, locked and
 * unlocked with a finger, given a token and an SSH key, and closed to a page that came over plain HTTP.
 */

const AREA = 'vault';
const PASSPHRASE = 'four quiet random words';
/** A name for this computer that is not localhost, so its plain HTTP page may not open the Vault. */
const PLAIN_HOST = 'oide-server.test';

let ctx: LaunchedWebApp;
let page: Page;

test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.beforeAll(async () => {
  ctx = await launchWebApp({ OIDE_VAULT_PREVIEW: '1' }, { phone: true, hosts: [PLAIN_HOST], browserArgs: [`--host-resolver-rules=MAP ${PLAIN_HOST} 127.0.0.1`] });
  page = ctx.page;
});
test.afterAll(() => ctx?.close());

const main = () => page.getByRole('main');
const dialog = (name: string) => page.getByRole('dialog', { name, exact: true });
/** Every control in `scope` is there for a finger: 44px high, in reach, and no field that makes an iPhone zoom. */
async function expectForFinger(scope: Locator, fields = true): Promise<void> {
  await expectInReach(scope);
  for (const control of await scope.locator('button:visible, input:visible').all()) await expectFingerSize(control);
  if (fields) await expectFieldText(scope);
}

test('is the first row in More; a tap opens it and makes a vault', async () => {
  const nav = page.getByRole('navigation', { name: 'Primary' });
  await expect(nav.getByRole('button')).toHaveText(['Agents', 'Artifacts', 'Source control', 'Autopilot', 'More']);
  await nav.getByRole('button', { name: 'More' }).tap();
  const rows = dialog('More').getByRole('listitem').getByRole('button');
  await expect(rows.nth(0)).toHaveText('Vault');
  await expect(rows.nth(1)).toHaveText('Files');
  await expectFingerSize(rows.nth(0));
  await phoneShot(page, AREA, '0-more');
  await rows.nth(0).tap();
  await expect(main().getByText('No vault yet')).toBeVisible();
  await expectForFinger(main(), false);
  await phoneShot(page, AREA, '1-no-vault-yet');

  await main().getByRole('button', { name: 'Create vault…' }).tap();
  const create = dialog('Create the vault');
  await create.getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
  await create.getByLabel('Passphrase again').fill(PASSPHRASE);
  await expectForFinger(create);
  await phoneShot(page, AREA, '2-choose-a-passphrase');
  await create.getByRole('button', { name: 'Continue' }).tap();

  const saved = dialog('Save your recovery code');
  await expect(saved.getByRole('button', { name: 'Done' })).toBeDisabled();
  await saved.getByText('I have saved the code somewhere else').tap();
  await expectForFinger(saved, false);
  await phoneShot(page, AREA, '3-recovery-code');
  await saved.getByRole('button', { name: 'Done' }).tap();
  await expect(main().getByText(/^Unlocked since/)).toBeVisible();
  await expectForFinger(main(), false);
  await phoneShot(page, AREA, '4-unlocked');
  await main().getByRole('button', { name: 'Replace code…' }).tap();
  await expectForFinger(dialog('Replace the recovery code'));
  await phoneShot(page, AREA, '9-replace-the-code');
  await dialog('Replace the recovery code').getByRole('button', { name: 'Cancel' }).tap();
});

test('after a restart it is locked, and the passphrase unlocks it', async () => {
  await ctx.restart();
  page = ctx.page;
  await goToScreen(page, 'Vault');
  await expect(main().getByText('The vault is locked')).toBeVisible();
  await expectForFinger(main());
  await phoneShot(page, AREA, '5-locked');
  const field = main().getByLabel('Passphrase', { exact: true });
  await field.fill('not the passphrase');
  await main().getByRole('button', { name: 'Unlock' }).tap();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription('That is not the passphrase. Try again.');
  await phoneShot(page, AREA, '6-wrong-passphrase');

  await main().getByRole('button', { name: 'Forgot it? Use the recovery code' }).tap();
  await expectForFinger(dialog('Use the recovery code'));
  await phoneShot(page, AREA, '8-forgot-the-passphrase');
  await dialog('Use the recovery code').getByRole('button', { name: 'Cancel' }).tap();

  await field.fill(PASSPHRASE);
  await main().getByRole('button', { name: 'Unlock' }).tap();
  await expect(main().getByText(/^Unlocked since/)).toBeVisible();
});

test('Lock now locks it for every tab; the unlock dialog opens from the command bar', async () => {
  const other = await ctx.openTab();
  await goToScreen(other, 'Vault');
  await expect(other.getByText(/^Unlocked since/)).toBeVisible();
  await main().getByRole('button', { name: 'Lock now' }).tap();
  await expect(main().getByText('The vault is locked')).toBeVisible();
  await expect(other.getByText('The vault is locked')).toBeVisible();
  await other.close();

  await goToScreen(page, 'Agents');
  await page.getByRole('banner').getByRole('button', { name: /run a command/ }).tap();
  await page.keyboard.type('Unlock the Vault');
  await page.getByRole('option', { name: /Unlock the Vault/ }).tap();
  const unlock = dialog('Unlock the vault');
  await unlock.getByLabel('Passphrase', { exact: true }).fill('not the passphrase');
  await unlock.getByRole('button', { name: 'Unlock' }).tap();
  await expect(unlock.getByLabel('Passphrase', { exact: true })).toHaveAttribute('aria-invalid', 'true');
  await expectForFinger(unlock);
  await phoneShot(page, AREA, '7-unlock-dialog-wrong-passphrase');
  await unlock.getByRole('button', { name: 'Cancel' }).tap();
  expect(ctx.consoleErrors).toEqual([]);
});

const MARKER = 'MARKER-do-not-keep-this';
/** Nothing on the page is wider than the window, whatever it lies in. */
const expectNoSidewaysScroll = async () => {
  const wide = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('main, main *, [data-testid="vault-panel"], [data-testid="vault-panel"] *')]
      .filter((el) => el.scrollWidth > el.clientWidth + 1 && ['auto', 'scroll'].includes(getComputedStyle(el).overflowX) && el.checkVisibility())
      .map((el) => `${el.tagName} ${el.className}`),
  );
  expect(wide, 'boxes that scroll sideways').toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
};
/** The picture and the checks at both sizes. */
const checkSheet = async (sheet: Locator, name: string, fields = true) => {
  for (const size of [{ width: 360, height: 800 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await expectForFinger(sheet, fields);
    await expectNoSidewaysScroll();
    await phoneShot(page, AREA, name);
  }
};

test('a pasted token goes in, and its value is nowhere on the page afterwards', async () => {
  await goToScreen(page, 'Vault');
  await main().getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
  await main().getByRole('button', { name: 'Unlock' }).tap();
  await expect(main().getByText('No entries yet')).toBeVisible();
  await checkSheet(main(), '11-no-entries', false);

  await main().getByRole('button', { name: 'Add entry' }).tap();
  const form = dialog('Add an entry');
  await form.getByLabel('Name', { exact: true }).fill('Sentry token');
  await form.getByLabel('Note for agents').fill('Read-only access to the oide project. Use it to look up crash reports.');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.evaluate((text) => navigator.clipboard.writeText(text), MARKER);
  await form.getByLabel('Value', { exact: true }).tap();
  await page.keyboard.press('Control+V');
  await expect(form.getByLabel('Value', { exact: true })).toHaveValue(MARKER);
  await page.evaluate(() => navigator.clipboard.writeText(''));
  await form.getByLabel('Only these addresses').fill('sentry.io,eu.sentry.io,');
  await expect(form.getByRole('listitem')).toHaveText(['sentry.io', 'eu.sentry.io']);
  await form.getByRole('button', { name: 'Remove eu.sentry.io' }).tap();
  await expect(form.getByRole('listitem')).toHaveText(['sentry.io']);
  await checkSheet(form, '12-add-a-token');

  // Back asks first, since the form is half filled.
  await page.goBack();
  await expect(dialog('Discard this entry?')).toBeVisible();
  await expectForFinger(dialog('Discard this entry?'), false);
  await phoneShot(page, AREA, '13-discard');
  await dialog('Discard this entry?').getByRole('button', { name: 'Keep editing' }).tap();
  await form.getByRole('button', { name: 'Add entry' }).tap();

  const entry = dialog('Sentry token');
  await expect(entry.getByText('Added. Agents can use it only when you allow it.')).toBeVisible();
  const all = await page.evaluate(() => [document.documentElement.outerHTML, ...[...document.querySelectorAll('input')].map((f) => f.value), JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })].join('\n'));
  expect(all).not.toContain('MARKER');
  await entry.getByRole('button', { name: 'Close' }).tap();
  await expect(main().getByRole('button', { name: /^Sentry token/ })).toBeVisible();
});

test('oIDE makes an SSH key, and its public half is copied', async () => {
  await main().getByRole('button', { name: 'Add entry' }).tap();
  const form = dialog('Add an entry');
  await form.getByRole('radio', { name: 'SSH key' }).tap();
  await form.getByLabel('Name', { exact: true }).fill('GitHub deploy key');
  await form.getByLabel('Note for agents').fill('Pushes to our GitHub repositories. Use it for release branches and docs.');
  await form.getByLabel('Only these addresses').fill('github.com');
  await checkSheet(form, '14-add-an-ssh-key');
  await form.getByRole('button', { name: 'Add entry' }).tap();

  const entry = dialog('GitHub deploy key');
  await expect(entry.getByText('New key made. Copy its public half to the server.')).toBeVisible();
  await checkSheet(entry, '15-new-key-made', false);
  await entry.getByRole('button', { name: 'Copy' }).tap();
  const line = await entry.getByTestId('vault-public-key').innerText();
  expect(line).toMatch(/^ssh-ed25519 /);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(line);
  await entry.getByRole('button', { name: 'Close' }).tap();
  await main().getByRole('button', { name: /^GitHub deploy key/ }).tap();
  await checkSheet(entry, '16-an-entry', false);
  await page.goBack();
  await expect(entry).toBeHidden();
  await checkSheet(main(), '17-the-list', false);
});

test('the other forms fit too', async () => {
  await main().getByRole('button', { name: 'Add entry' }).tap();
  const form = dialog('Add an entry');
  await form.getByRole('radio', { name: 'Login' }).tap();
  await checkSheet(form, '18-add-a-login');
  await form.getByRole('radio', { name: 'SSH key' }).tap();
  await form.getByRole('radio', { name: 'Paste a key' }).tap();
  await checkSheet(form, '19-paste-an-ssh-key');
  await form.getByRole('radio', { name: 'File' }).tap();
  await checkSheet(form, '20-add-a-file');
  // Nothing is typed: it closes at once.
  await form.getByRole('button', { name: 'Close' }).tap();
  await expect(form).toBeHidden();
  expect(ctx.consoleErrors).toEqual([]);
});

test('over plain HTTP it does not open, and says what to do', async () => {
  const url = new URL(ctx.url);
  url.hostname = PLAIN_HOST;
  const plain = await ctx.openTab(url.href);
  await goToScreen(plain, 'Vault');
  await expect(plain.getByRole('main').getByText('The vault needs HTTPS')).toBeVisible();
  await expect(plain.getByRole('main').getByRole('button')).toHaveCount(0);
  await expect(plain.getByRole('main').locator('input')).toHaveCount(0);
  await phoneShot(plain, AREA, '10-needs-https');
  await plain.setViewportSize({ width: 1280, height: 800 });
  await phoneShot(plain, AREA, '10-needs-https');
  await plain.close();
});
