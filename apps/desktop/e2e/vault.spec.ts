import { mkdirSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * The Vault on the desktop (wiki screen-vault.md), with the keyboard alone: made, its code saved, locked by a restart,
 * unlocked, locked by hand and recovered with the code. On a phone: phone-vault.spec.ts.
 */

const PASSPHRASE = 'four quiet random words';
const NEXT = 'another set of good words';
const OUT = resolve(import.meta.dirname, '../test-results/vault');

let ctx: LaunchedApp;
let userData: string;
let code: string;

test.describe.configure({ mode: 'serial', timeout: 120_000 });
const start = async () => {
  ctx = await launchApp({ OIDE_VAULT_PREVIEW: '1', OIDE_CLAUDE_PATH: FAKE_CLAUDE }, { userData });
  await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 800));
};
test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'oide-e2e-vault-'));
  await start();
});
test.afterAll(async () => {
  await ctx?.close();
  await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const page = (): Page => ctx.page;
const dialog = (name: string) => page().getByRole('dialog', { name, exact: true });
const shot = async (name: string) => {
  mkdirSync(OUT, { recursive: true });
  await page().screenshot({ path: join(OUT, `${name}-1280x800.png`) });
};
/** Tab until the control has the focus, as a person without a mouse gets there. */
async function tabTo(name: string, role: 'button' | 'checkbox' = 'button'): Promise<void> {
  const target = page().getByRole(role, { name, exact: true });
  await expect(target).toBeVisible();
  for (let i = 0; i < 60; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page().keyboard.press('Tab');
  }
  throw new Error(`Tab does not reach "${name}"`);
}
const press = async (name: string) => {
  await tabTo(name);
  await page().keyboard.press('Enter');
};
const openVault = async () => {
  await press('Vault');
  await expect(page().getByRole('heading', { name: 'Vault', exact: true })).toBeVisible();
};
/** The one field with an error: marked, focused, and linked to the text. */
const expectError = async (label: string, text: string) => {
  const field = page().getByLabel(label, { exact: true });
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription(text);
  await expect(field).toBeFocused();
  await expect(page().getByRole('alert').filter({ hasText: text })).toBeVisible();
};

test('creates the vault, and shows the recovery code until it is saved', async () => {
  const rail = page().getByRole('navigation', { name: 'Primary' }).getByRole('button');
  const names = await rail.evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')));
  expect(names.slice(names.indexOf('Source control'), names.indexOf('Autopilot') + 1)).toEqual(['Source control', 'Vault', 'Autopilot']);
  await openVault();
  await expect(page().getByText('No vault yet')).toBeVisible();
  await shot('1-no-vault-yet');
  await press('Create vault…');
  await expect(page().getByLabel('Passphrase', { exact: true })).toBeFocused();
  await page().keyboard.type(PASSPHRASE);
  await page().keyboard.press('Tab');
  await page().keyboard.type('something else');
  await page().keyboard.press('Enter');
  await expectError('Passphrase again', 'This is not the same passphrase.');
  // The text is selected: typing replaces it.
  await page().keyboard.type(PASSPHRASE);
  await shot('2-choose-a-passphrase');
  await page().keyboard.press('Enter');

  await expect(dialog('Save your recovery code')).toBeVisible();
  code = (await page().getByTestId('vault-recovery-code').innerText()).trim().replace(/\s+/, '-');
  expect(code).toMatch(/^([A-Z0-9]{4}-){7}[A-Z0-9]{4}$/);
  const done = page().getByRole('button', { name: 'Done' });
  await expect(done).toBeDisabled();
  await page().keyboard.press('Escape');
  await expect(dialog('Save your recovery code')).toBeVisible();
  await tabTo('I have saved the code somewhere else', 'checkbox');
  await page().keyboard.press('Space');
  await shot('3-recovery-code');
  await press('Done');
  await expect(dialog('Save your recovery code')).toBeHidden();
  await expect(page().getByText(/^Unlocked since \d\d:\d\d$/)).toBeFocused();
  await shot('4-unlocked');
});

test('a restart locks it; a wrong passphrase says so, and the right one opens it', async () => {
  await ctx.close();
  await start();
  await openVault();
  await expect(page().getByText(/oIDE restarted at \d\d:\d\d/)).toBeVisible();
  await shot('5-locked');
  const field = page().getByLabel('Passphrase', { exact: true });
  await tabTo('Unlock');
  await page().keyboard.press('Shift+Tab');
  await expect(field).toBeFocused();
  await page().keyboard.type('not the passphrase');
  await page().keyboard.press('Enter');
  await expectError('Passphrase', 'That is not the passphrase. Try again.');
  await shot('6-wrong-passphrase');
  await page().keyboard.type(PASSPHRASE);
  await page().keyboard.press('Enter');
  await expect(page().getByText(/^Unlocked since/)).toBeFocused();
});

test('locks it, and the unlock dialog opens over another screen', async () => {
  await press('Lock now');
  await expect(page().getByText('The vault is locked')).toBeFocused();
  await expect(page().getByLabel('Passphrase', { exact: true })).toHaveValue('');
  await press('Settings');
  await expect(page().getByTestId('vault-screen')).toHaveCount(0);
  await page().keyboard.press('Control+k');
  await page().keyboard.type('Unlock the Vault');
  await page().keyboard.press('Enter');
  const unlock = dialog('Unlock the vault');
  await expect(unlock.getByLabel('Passphrase', { exact: true })).toBeFocused();
  await page().keyboard.type('not the passphrase');
  await page().keyboard.press('Enter');
  await expectError('Passphrase', 'That is not the passphrase. Try again.');
  await shot('7-unlock-dialog-wrong-passphrase');
  await page().keyboard.press('Escape');
  await expect(unlock).toBeHidden();
});

test('the recovery code opens it with a new passphrase, and can be replaced', async () => {
  await openVault();
  await press('Forgot it? Use the recovery code');
  await expect(page().getByLabel('Recovery code', { exact: true })).toBeFocused();
  await shot('8-forgot-the-passphrase');
  await page().keyboard.type(code.toLowerCase());
  await page().keyboard.press('Tab');
  await page().keyboard.type(NEXT);
  await page().keyboard.press('Tab');
  await page().keyboard.type(NEXT);
  await page().keyboard.press('Enter');
  await expect(page().getByText(/^Unlocked since/)).toBeVisible();

  await press('Replace code…');
  await expect(page().getByLabel('Passphrase', { exact: true })).toBeFocused();
  await shot('9-replace-the-code');
  await page().keyboard.type(NEXT);
  await page().keyboard.press('Enter');
  await expect(dialog('Save your recovery code')).toBeVisible();
  expect((await page().getByTestId('vault-recovery-code').innerText()).trim().replace(/\s+/, '-')).not.toBe(code);
  await tabTo('I have saved the code somewhere else', 'checkbox');
  await page().keyboard.press('Space');
  await press('Done');
  await expect(page().getByRole('button', { name: 'Replace code…' })).toBeFocused();
  expect(ctx.consoleErrors).toEqual([]);
});
