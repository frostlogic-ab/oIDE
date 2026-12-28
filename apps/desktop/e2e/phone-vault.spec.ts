import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectFieldText, expectFingerSize, expectInReach, goToScreen, phoneShot } from './phone';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The Vault on a phone (wiki screen-vault.md › On a phone), on the built web server: found in More, made, locked and
 * unlocked with a finger, and closed to a page that came over plain HTTP.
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
