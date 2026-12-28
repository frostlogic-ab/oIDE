import { mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';
import { addCommandToken, asking, damageLog, expectAsksAndDeny, expectSaid, giveAccess, invoker, makePrograms, makeRepo, RELEASE, runWithToken, startService, toastsIn, useEntry } from './vault-setup';

/**
 * The Vault on the desktop (wiki screen-vault.md), with the keyboard alone: made, its code saved, locked by a restart,
 * unlocked, locked by hand and recovered with the code. Then entries of each kind: added, opened, edited, replaced, shown, copied, given to a project, revoked and removed. Last the log: what an agent did with one, access revoked from its row, and a damaged log. On a phone: phone-vault.spec.ts.
 */

const PASSPHRASE = 'four quiet random words';
const NEXT = 'another set of good words';
const OUT = resolve(import.meta.dirname, '../test-results/vault');

let ctx: LaunchedApp;
let userData: string;
let code: string;
let project: { dir: string; repo: string };
let path: string;

test.describe.configure({ mode: 'serial', timeout: 120_000 });
const start = async () => {
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_OPEN_PATHS: project.repo, PATH: path }, { userData });
  await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 800));
};
test.beforeAll(async () => {
  project = makeRepo();
  path = makePrograms(project.dir);
  userData = mkdtempSync(join(tmpdir(), 'oide-e2e-vault-'));
  await start();
});
test.afterAll(async () => {
  await ctx?.close();
  for (const dir of [userData, project.dir]) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const page = (): Page => ctx.page;
const dialog = (name: string) => page().getByRole('dialog', { name, exact: true });
const shot = async (name: string, { messages = false } = {}) => {
  if (!messages) for (const close of await page().getByRole('button', { name: /^Dismiss: / }).all()) await close.dispatchEvent('click', undefined, { timeout: 1000 }).catch(() => undefined);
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
  await expect.poll(() => ctx.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(line);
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

/** Opens an entry from its row. */
const openEntry = async (name: string) => {
  await row(name).focus();
  await page().keyboard.press('Enter');
  await expect(panel(name)).toBeVisible();
};
/** Gives a wrong passphrase first, then the right one. */
const givePassphrase = async (shotName?: string) => {
  await expect(page().getByLabel('Passphrase', { exact: true })).toBeFocused();
  if (shotName) await shot(shotName);
  await page().keyboard.type('not the passphrase');
  await page().keyboard.press('Enter');
  await expectError('Passphrase', 'That is not the passphrase. Try again.');
  await page().keyboard.type(NEXT);
  await page().keyboard.press('Enter');
};

test('edits an entry: a note as it is, a new address only with the passphrase', async () => {
  const { id: projectId } = (await invoker(page())('projects.open', { path: project.repo })) as { id: string };
  await giveAccess(page(), { entry: 'GitHub deploy key', projectId, passphrase: NEXT });
  await expect(row('GitHub deploy key')).toContainText('oide and 1 agent');
  await openEntry('GitHub deploy key');
  await tabTo('Edit', 'button', panel('GitHub deploy key'));
  await page().keyboard.press('Enter');
  let form = panel('Edit GitHub deploy key');
  await expect(form.getByLabel('Name', { exact: true })).toBeFocused();
  await page().keyboard.press('Tab');
  await page().keyboard.press('Control+a');
  await page().keyboard.type('Pushes to our GitHub repositories.');
  await expect(form.getByLabel('Passphrase')).toHaveCount(0);
  await tabTo('Save', 'button', form);
  await page().keyboard.press('Enter');
  await expect(panel('GitHub deploy key').getByText('Saved.')).toBeFocused();
  await expect(panel('GitHub deploy key').getByText('Pushes to our GitHub repositories.')).toBeVisible();

  await tabTo('Edit', 'button', panel('GitHub deploy key'));
  await page().keyboard.press('Enter');
  form = panel('Edit GitHub deploy key');
  await typeIn(form, 'Only these addresses', 'ssh.github.com');
  await page().keyboard.press('Enter');
  await expect(form.getByText('oide and 1 agent already have access. They can also use the key for ssh.github.com once you save.')).toBeVisible();
  await shot('22-edit');
  await page().keyboard.press('Enter');
  await expectError('Passphrase', 'Enter the passphrase.');
  await givePassphrase();
  await expect(panel('GitHub deploy key').getByText('Saved.')).toBeFocused();
  await expect(row('GitHub deploy key')).toContainText('SSH key · only github.com, ssh.github.com');
});

test('replaces a token, and an SSH key with one oIDE makes', async () => {
  const before = await panel('GitHub deploy key').getByTestId('vault-public-key').innerText();
  await tabTo('Replace value…', 'button', panel('GitHub deploy key'));
  await page().keyboard.press('Enter');
  await expect(dialog('Replace GitHub deploy key').getByRole('radio', { name: 'Generate a new key' })).toBeFocused();
  await shot('23-replace-an-ssh-key');
  await tabTo('Replace', 'button', dialog('Replace GitHub deploy key'));
  await page().keyboard.press('Enter');
  await expect(panel('GitHub deploy key').getByText('New key made. Copy its public half to the server.')).toBeFocused();
  await expect(panel('GitHub deploy key').getByTestId('vault-public-key')).toHaveText(/^ssh-ed25519 /);
  await expect(panel('GitHub deploy key').getByTestId('vault-public-key')).not.toHaveText(before);
  await expect(row('GitHub deploy key')).toContainText('oide and 1 agent');
  await shot('24-new-key-made');

  await openEntry('Sentry token');
  await tabTo('Replace value…', 'button', panel('Sentry token'));
  await page().keyboard.press('Enter');
  await expect(dialog('Replace Sentry token').getByLabel('New value')).toBeFocused();
  await shot('25-replace');
  await page().keyboard.type(`${MARKER}-2`);
  await page().keyboard.press('Enter');
  await expect(panel('Sentry token').getByText('Replaced. Access stays as it was.')).toBeFocused();
  await expectNoMarker();
});

test('shows a value until the window loses the focus, and copies it', async () => {
  const entry = panel('Sentry token');
  await tabTo('Show…', 'button', entry);
  await page().keyboard.press('Enter');
  await expect(dialog('Show Sentry token?').getByText('This is written to the log.')).toBeVisible();
  await givePassphrase('26-show');
  await expect(entry.getByText(`${MARKER}-2`, { exact: true })).toBeVisible();
  await expect(entry.getByRole('button', { name: 'Hide' })).toBeFocused();
  await shot('27-shown');
  await page().evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(entry.getByRole('img', { name: 'Hidden' })).toBeVisible();
  await expectNoMarker();

  await tabTo('Copy…', 'button', entry);
  await page().keyboard.press('Enter');
  await givePassphrase('28-copy');
  await expect(page().getByText('Copied. It is cleared from the clipboard after 60 seconds.')).toBeVisible();
  expect(await ctx.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`${MARKER}-2`);
  await expectNoMarker();
});

/** The tab Access of the entry that is open. */
const openAccess = async (entry: Locator) => {
  await entry.getByRole('tab', { name: 'Details' }).focus();
  await page().keyboard.press('ArrowRight');
  await expect(entry.getByRole('tab', { name: 'Access' })).toHaveAttribute('aria-selected', 'true');
};
const holders = (entry: Locator) => entry.getByRole('list', { name: 'Who has access' }).getByRole('listitem');
const projectIdOf = async () => ((await invoker(page())('projects.list', undefined)) as Array<{ id: string }>)[0]!.id;

test('a project gets access in advance: its agent uses the entry without asking; once revoked, the next use asks', async () => {
  await addCommandToken(page());
  const projectId = await projectIdOf();
  await openEntry(RELEASE);
  const entry = panel(RELEASE);
  await openAccess(entry);
  await expect(entry.getByText('Nobody has access')).toBeVisible();
  await shot('40-nobody-has-access');
  await tabTo('Give access', 'button', entry);
  await page().keyboard.press('Enter');
  await expect(entry.getByRole('radio', { name: /^A project/ })).toBeFocused();
  await expect(entry.getByLabel('Project', { exact: true })).toHaveValue(projectId);
  await expect(entry.getByRole('checkbox', { name: /^Autopilot and scheduled agents too/ })).not.toBeChecked();
  for (let i = 0; i < 10 && !(await entry.getByLabel('Passphrase', { exact: true }).evaluate((el) => el === document.activeElement)); i++) await page().keyboard.press('Tab');
  await givePassphrase('41-give-a-project-access');
  await expect(entry.getByText('Who has access · 1')).toBeFocused();
  await expect(holders(entry)).toHaveText(/^All agents in oideSince \d\d:\d\d · not used yetRevokeAlways$/);
  await expect(row(RELEASE)).toContainText('oide');

  await expectSaid(page(), await runWithToken(page(), projectId, 'Publish version 1.14.2', 'publish'), 'published');
  expect(await asking(page())).toEqual([]);
  await expect(holders(entry)).toHaveText(/used today \d\d:\d\d/);

  const watcher = await runWithToken(page(), projectId, 'Watch the release', 'watch');
  await expect(holders(entry)).toHaveText(/in use now/, { timeout: 30_000 });
  await shot('42-in-use-now');
  await tabTo('Revoke access for All agents in oide', 'button', entry);
  await page().keyboard.press('Enter');
  await expect(entry.getByText('Nobody has access')).toBeFocused();
  await expect(page().getByText(`All agents in oide can no longer use ${RELEASE}. 1 use under way was stopped.`)).toBeVisible();
  await toastsIn(page());
  await shot('43-revoked', { messages: true });
  await expectSaid(page(), watcher, 'the user took the access back');
  await expect(row(RELEASE)).toContainText('No access given');

  await expectAsksAndDeny(page(), await runWithToken(page(), projectId, 'Publish version 1.14.3', 'publish'));
});

test('shows an agent and a project that have access, and gives one agent access for its session', async () => {
  await openEntry('GitHub deploy key');
  const entry = panel('GitHub deploy key');
  await expect(entry.getByRole('tab', { name: 'Access' })).toHaveAttribute('aria-selected', 'true');
  await expect(holders(entry)).toHaveText([/^All agents in oide/, /^Publish version 1\.14\.1Agent in oide/]);
  await shot('44-who-has-access');

  await openEntry(RELEASE);
  await tabTo('Give access', 'button', panel(RELEASE));
  await page().keyboard.press('Enter');
  await expect(panel(RELEASE).getByRole('radio', { name: /^A project/ })).toBeFocused();
  await page().keyboard.press('ArrowLeft');
  await expect(panel(RELEASE).getByRole('radio', { name: 'This session', exact: true })).toBeChecked();
  await expect(panel(RELEASE).getByLabel('Passphrase')).toHaveCount(0);
  await shot('45-give-one-agent-access');
  const who = panel(RELEASE).getByLabel('Agent', { exact: true });
  await who.selectOption({ label: 'Publish version 1.14.1 (oide)' });
  await tabTo('Give access', 'button', panel(RELEASE));
  await page().keyboard.press('Enter');
  await expect(holders(panel(RELEASE))).toHaveText(/^Publish version 1\.14\.1Agent in oide · since \d\d:\d\d · not used yetRevokeThis session$/);
  await expect(row(RELEASE)).toContainText('1 agent');
  await shot('46-one-agent-has-access');
  await tabTo('Revoke access for Publish version 1.14.1', 'button', panel(RELEASE));
  await page().keyboard.press('Enter');
  await expect(panel(RELEASE).getByText('Nobody has access')).toBeFocused();
});

test('removes an entry, and says who loses access', async () => {
  await openEntry('GitHub deploy key');
  await panel('GitHub deploy key').getByRole('tab', { name: 'Access' }).focus();
  await page().keyboard.press('ArrowLeft');
  await tabTo('Remove…', 'button', panel('GitHub deploy key'));
  await page().keyboard.press('Enter');
  const ask = dialog('Remove GitHub deploy key?');
  await expect(ask.getByText('oide and 1 agent lose access at once. The log is kept.')).toBeVisible();
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await shot('29-remove');
  await tabTo('Remove entry', 'button', ask);
  await page().keyboard.press('Enter');
  await expect(page().getByTestId('vault-panel')).toHaveCount(0);
  await expect(list().getByRole('listitem')).toHaveCount(4);
  await expect(row('GitHub deploy key')).toHaveCount(0);
  await expect(page().getByRole('button', { name: 'Add entry' })).toBeFocused();
  expect(ctx.consoleErrors).toEqual([]);
});

const PUBLISH = 'Publish version 1.14.1';
const REASON = 'Version 1.14.1 is tagged and all checks passed. Publishing it is the last step.';
const logRow = (scope: Page | Locator, name: string | RegExp) => scope.locator('[data-log-row]').filter({ hasText: name });
/** The next tab of a list, with the arrow key. */
const nextTab = async (tabs: 'Entry' | 'Vault', name: string) => {
  const all = page().getByRole('tablist', { name: tabs, exact: true });
  await all.getByRole('tab', { selected: true }).focus();
  await page().keyboard.press('ArrowRight');
  await expect(all.getByRole('tab', { name, exact: true })).toBeFocused();
  await expect(all.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
};

test('the log shows a use with its reason and result, and revokes the access that let it in', async () => {
  const service = await startService();
  try {
    const invoke = invoker(page());
    const [{ id: projectId }] = (await invoke('projects.list', undefined)) as [{ id: string }];
    await invoke('vault.addEntry', { name: 'npm publish token', note: 'For releases', hosts: [service.host], commands: [], value: { kind: 'token', token: MARKER } });
    await useEntry(page(), { projectId, title: 'Tidy the changelog', entry: 'npm publish token', host: service.host, reason: 'I want to look at the last version.', decision: 'denied' });
    await useEntry(page(), { projectId, title: PUBLISH, entry: 'npm publish token', host: service.host, reason: REASON, decision: 'session' });

    // Of the entry.
    await openEntry('npm publish token');
    const entry = panel('npm publish token');
    await nextTab('Entry', 'Access');
    await nextTab('Entry', 'Log');
    const used = logRow(entry, PUBLISH);
    await expect(used).toContainText(`“${REASON}”`);
    await expect(used).toContainText('This session');
    await expect(used).toContainText('Answered 200');
    await expect(logRow(entry, 'Tidy the changelog')).toContainText('Denied');
    await expect(logRow(entry, 'You added the entry')).toBeVisible();
    await shot('30-log-of-an-entry');

    // Of the whole Vault: the same use, what the person did, and an entry that is gone.
    await nextTab('Vault', 'Log');
    const main = page().getByRole('main');
    await expect(main.getByText('Checked: no row was changed or is missing.')).toBeVisible();
    await expect(logRow(main, PUBLISH).first()).toContainText('npm publish token');
    await expect(logRow(main, PUBLISH).first()).toContainText('Answered 200');
    await expect(logRow(main, 'You removed the entry')).toContainText('GitHub deploy key (removed)');
    await shot('31-log-of-the-vault');

    const row = logRow(main, REASON);
    await row.getByRole('button').focus();
    await page().keyboard.press('Enter');
    const open = main.locator('[data-log-row][data-open]');
    await expect(open).toContainText(`PUT /packages/oide`);
    await expect(open).toContainText(/This session, by you at \d\d:\d\d/);
    await expect(open).toContainText('Answered 200. oIDE added the credential to the request.');
    await expect(open.getByRole('button', { name: 'Open agent' })).toBeVisible();
    await shot('32-an-open-row');
    await tabTo('Revoke access for this agent', 'button', open);
    await page().keyboard.press('Enter');
    await expect(open.getByRole('button', { name: /^Revoke access/ })).toHaveCount(0);
    await expect(open.getByRole('button', { expanded: true })).toBeFocused();
    await expect(logRow(main, 'Revoked').first()).toContainText('by you, for Publish version 1.14.1');
    const { access } = (await invoke('vault.listAccess', undefined)) as { access: Array<{ how: string }> };
    expect(access.filter((a) => a.how === 'session')).toEqual([]);

    await main.getByLabel('Agent', { exact: true }).selectOption({ label: 'Tidy the changelog' });
    await expect(main.locator('[data-log-row]')).toHaveCount(1);
    await expect(main.locator('[data-log-row]')).toContainText('I want to look at the last version.');
    await main.getByLabel('Agent', { exact: true }).selectOption({ label: 'All agents' });
    await expect(logRow(main, 'You added the entry').first()).toBeVisible();
    await expectNoMarker();
  } finally {
    service.close();
  }
});

test('new rows do not move the log a person reads', async () => {
  const main = page().getByRole('main');
  const oldest = logRow(main, 'You created the vault');
  await oldest.scrollIntoViewIfNeeded();
  const top = async () => Math.round((await oldest.boundingBox())!.y);
  const before = await top();
  const count = await main.locator('[data-log-row]').count();
  const invoke = invoker(page());
  const { entries } = (await invoke('vault.listEntries', undefined)) as { entries: Array<{ id: string; name: string; hosts: string[]; commands: string[] }> };
  const { id, name, hosts, commands } = entries.find((e) => e.name === 'npm publish token')!;
  for (const note of ['For releases only', 'For releases']) await invoke('vault.editEntry', { id, name, note, hosts, commands });
  await expect(main.locator('[data-log-row]')).toHaveCount(count + 2);
  expect(await top()).toBe(before);
});

test('a log changed outside oIDE says so, with the times', async () => {
  damageLog(userData);
  const main = page().getByRole('main');
  await nextTab('Vault', 'Entries');
  await nextTab('Vault', 'Log');
  await expect(main.getByRole('alert')).toContainText('The log does not add up');
  await expect(main.getByRole('alert')).toContainText(/At least one row (at|between \d\d:\d\d and) \d\d:\d\d today was changed or removed outside oIDE\./);
  await shot('33-a-damaged-log');
  expect(ctx.consoleErrors).toEqual([]);
});

test('a vault nobody can open is removed on its locked screen, with no passphrase', async () => {
  await nextTab('Vault', 'Entries');
  await press('Lock now');
  await press('Remove this vault…');
  const remove = dialog('Remove this vault?');
  await expect(remove.getByLabel('Type remove to confirm')).toBeFocused();
  await page().keyboard.type('remove');
  await shot('34-remove-the-vault');
  await page().keyboard.press('Enter');
  await expect(remove).toBeHidden();
  await expect(page().getByText('No vault yet')).toBeFocused();
  expect(readdirSync(join(userData, 'backups')).filter((f) => f.includes('removed-vault'))).toHaveLength(1);
  expect(ctx.consoleErrors).toEqual([]);
});
