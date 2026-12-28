import { mkdirSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * The Vault on the desktop (wiki screen-vault.md), with the keyboard alone: made, its code saved, locked by a restart,
 * unlocked, locked by hand and recovered with the code. Then entries of each kind: added and opened. On a phone: phone-vault.spec.ts.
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
async function tabTo(name: string, role: 'button' | 'checkbox' | 'textbox' = 'button', scope: Page | Locator = page()): Promise<void> {
  const target = scope.getByRole(role, { name, exact: true });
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
});

const MARKER = 'MARKER-do-not-keep-this';
const panel = (name: string) => page().getByRole('complementary', { name, exact: true });
const list = () => page().getByRole('region', { name: 'Entries' });
const row = (name: string) => list().getByRole('button', { name: new RegExp(`^${name}`) });
/** Opens the form, whose first control is Kind, and chooses one with the arrow keys. */
async function addKind(kind: 'Token' | 'Login' | 'SSH key' | 'File'): Promise<Locator> {
  await press('Add entry');
  const form = panel('Add an entry');
  await expect(form.getByRole('radio', { name: 'Token' })).toBeFocused();
  for (let i = ['Token', 'Login', 'SSH key', 'File'].indexOf(kind); i > 0; i--) await page().keyboard.press('ArrowRight');
  await expect(form.getByRole('radio', { name: kind, exact: true })).toBeChecked();
  return form;
}
const typeIn = async (form: Locator, field: string, text: string) => {
  const target = form.getByLabel(field, { exact: true });
  for (let i = 0; i < 30 && !(await target.evaluate((el) => el === document.activeElement)); i++) await page().keyboard.press('Tab');
  await expect(target).toBeFocused();
  await page().keyboard.type(text);
};
/** Not in the page, its fields or what the browser keeps for it. */
const expectNoMarker = async () => {
  const all = await page().evaluate(() => [document.documentElement.outerHTML, ...[...document.querySelectorAll<HTMLInputElement>('input, textarea')].map((f) => f.value), JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })].join('\n'));
  expect(all).not.toContain('MARKER');
};

test('adds a token, a login and a file; no value stays in the page', async () => {
  await expect(list().getByText('No entries yet')).toBeVisible();
  await shot('10-no-entries');
  let form = await addKind('Token');
  await typeIn(form, 'Name', 'Sentry token');
  await typeIn(form, 'Note for agents', 'Read-only access to the oide project. Use it to look up crash reports.');
  await typeIn(form, 'Value', MARKER);
  await typeIn(form, 'Only these addresses', 'sentry.io');
  await page().keyboard.press('Enter');
  await expect(form.getByRole('button', { name: 'Remove sentry.io' })).toBeVisible();
  await shot('11-add-a-token');
  // Enter in the empty field sends the form.
  await page().keyboard.press('Enter');
  await expect(panel('Sentry token').getByText('Added. Agents can use it only when you allow it.')).toBeFocused();
  await expect(row('Sentry token')).toContainText('Token · only sentry.io');
  await expect(row('Sentry token')).toContainText('No access givenNever used');
  await expectNoMarker();

  form = await addKind('Login');
  await typeIn(form, 'Name', 'Staging login');
  await typeIn(form, 'User name', `${MARKER}-user`);
  await typeIn(form, 'Password', MARKER);
  await typeIn(form, 'Only these addresses', 'staging.example.com');
  await shot('12-add-a-login');
  await page().keyboard.press('Enter');
  await page().keyboard.press('Enter');
  await expect(panel('Staging login')).toBeVisible();
  await expectNoMarker();

  form = await addKind('File');
  await typeIn(form, 'Name', 'Analytics service account');
  await typeIn(form, 'Text', `{ "type": "service_account", "key": "${MARKER}" }`);
  await typeIn(form, 'Only these commands', 'gcloud storage cp; rm');
  await page().keyboard.press('Enter');
  await page().keyboard.press('Enter');
  await expectError('Only these commands', 'A command is a program and its first words, such as npm publish: no quotes, wildcards or shell signs.');
  await shot('13-add-a-file-refused');
  await page().keyboard.press('Backspace');
  await page().keyboard.press('Delete');
  await page().keyboard.type('gcloud storage cp');
  await shot('14-add-a-file');
  await page().keyboard.press('Enter');
  await page().keyboard.press('Enter');
  await expect(panel('Analytics service account')).toBeVisible();
  await expectNoMarker();
});

test('a Claude sign-in is refused at its field, and a half-filled form asks before it closes', async () => {
  const form = await addKind('Token');
  await typeIn(form, 'Name', 'Mine');
  // In two parts, so that no scanner takes this for a real one.
  await typeIn(form, 'Value', `sk-ant-${'oat01'}-${MARKER}`);
  await typeIn(form, 'Only these addresses', 'example.com');
  await page().keyboard.press('Enter');
  await page().keyboard.press('Enter');
  await expectError('Value', 'This is a Claude sign-in credential. The vault does not store those. Sign in under Settings › Claude Code instead.');
  await shot('15-claude-sign-in-refused');
  await tabTo('Cancel', 'button', form);
  await page().keyboard.press('Enter');
  await expect(dialog('Discard this entry?')).toBeVisible();
  await shot('16-discard');
  await page().keyboard.press('Escape');
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue('Mine');
  await tabTo('Cancel', 'button', form);
  await page().keyboard.press('Enter');
  await tabTo('Discard');
  await page().keyboard.press('Enter');
  await expect(page().getByTestId('vault-panel')).toHaveCount(0);
  await expect(page().getByRole('button', { name: 'Add entry' })).toBeFocused();
  await expectNoMarker();
});

test('makes an SSH key and copies its public half; each entry opens', async () => {
  const form = await addKind('SSH key');
  await typeIn(form, 'Name', 'GitHub deploy key');
  await typeIn(form, 'Note for agents', 'Pushes to our GitHub repositories. Use it for release branches and docs.');
  await typeIn(form, 'Only these addresses', 'github.com');
  await page().keyboard.press('Enter');
  await shot('17-add-an-ssh-key');
  await page().keyboard.press('Enter');
  const made = panel('GitHub deploy key');
  await expect(made.getByText('New key made. Copy its public half to the server.')).toBeFocused();
  await shot('18-new-key-made');
  await tabTo('Copy', 'button', made);
  await page().keyboard.press('Enter');
  const line = await made.getByTestId('vault-public-key').innerText();
  expect(line).toMatch(/^ssh-ed25519 [A-Za-z0-9+/=]+( \S+)?$/);
  expect(await ctx.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(line);
  await expect(page().getByRole('main')).not.toContainText('PRIVATE KEY');

  const seen = { 'Analytics service account': 'gcloud storage cp', 'GitHub deploy key': line, 'Sentry token': 'sentry.io', 'Staging login': 'staging.example.com' };
  await expect(list().getByRole('listitem')).toHaveCount(4);
  for (const [name, text] of Object.entries(seen)) {
    await row(name).focus();
    await page().keyboard.press('Enter');
    await expect(row(name)).toHaveAttribute('aria-current', 'true');
    await expect(panel(name).getByText(text, { exact: true })).toBeVisible();
    await expect(panel(name).getByRole('img', { name: 'Hidden' })).toBeVisible();
    if (name === 'GitHub deploy key') await shot('19-an-entry');
  }
  await tabTo('Close', 'button', panel('Staging login'));
  await page().keyboard.press('Enter');
  await expect(row('Staging login')).toBeFocused();
  await shot('20-the-list');

  // The form for a pasted key, for its picture.
  const paste = await addKind('SSH key');
  await paste.getByRole('radio', { name: 'Paste a key' }).click();
  await shot('21-paste-an-ssh-key');
  await tabTo('Cancel', 'button', paste);
  await page().keyboard.press('Enter');
  expect(ctx.consoleErrors).toEqual([]);
});
