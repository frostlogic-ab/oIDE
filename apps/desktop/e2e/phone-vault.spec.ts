import { writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectFieldText, expectFingerSize, expectInReach, goToScreen, phoneShot } from './phone';
import { askAs, KEY, knownServer, makeEntries, press, saidBy, SHORT_WAIT_ENV, TOKEN, toolCall, type Asked } from './vault-ask';
import { addCommandToken, damageLog, expectAsksAndDeny, expectSaid, giveAccess, invoker, makePrograms, makeRepo, RELEASE, runWithToken, startService, toastsIn, useEntry } from './vault-setup';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The Vault on a phone (wiki screen-vault.md › On a phone), on the built web server: found in More, made, locked and
 * unlocked with a finger, given a token and an SSH key, which are edited, replaced, shown, copied, given to a project and an agent, revoked and removed, its log read, and closed to a page that came over plain HTTP.
 */

const AREA = 'vault';
const PASSPHRASE = 'four quiet random words';
/** A name for this computer that is not localhost, so its plain HTTP page may not open the Vault. */
const PLAIN_HOST = 'oide-server.test';

let ctx: LaunchedWebApp;
let page: Page;
let project: { dir: string; repo: string };

test.describe.configure({ mode: 'serial', timeout: 120_000 });
test.beforeAll(async () => {
  project = makeRepo();
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: project.repo, OIDE_WEB_START_PATH: project.repo, PATH: makePrograms(project.dir) }, { phone: true, hosts: [PLAIN_HOST], browserArgs: [`--host-resolver-rules=MAP ${PLAIN_HOST} 127.0.0.1`] });
  page = ctx.page;
});
test.afterAll(async () => {
  await ctx?.close();
  await rm(project.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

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
    for (const close of await page.getByRole('button', { name: /^Dismiss: / }).all()) await close.dispatchEvent('click', undefined, { timeout: 1000 }).catch(() => undefined);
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
  await entry.getByRole('button', { name: 'Copy', exact: true }).tap();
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

const toastLift = () => page.evaluate(() => document.documentElement.style.getPropertyValue('--toast-lift'));
/** At both sizes the toast that stands there lies on no button of `sheet`. Fields and choices (`radio`) are not looked at: they scroll away from under it. */
const expectToastOffButtons = async (sheet: Locator, name: string) => {
  for (const size of [{ width: 360, height: 800 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await toastsIn(page);
    const covered = async () => {
      const toast = (await page.getByTestId('toasts').getByRole('status').boundingBox())!;
      const under: string[] = [];
      for (const button of await sheet.getByRole('button').all()) {
        const b = await button.boundingBox();
        if (b && b.x < toast.x + toast.width && toast.x < b.x + b.width && b.y < toast.y + toast.height && toast.y < b.y + b.height) under.push(await button.innerText());
      }
      return under;
    };
    await expect.poll(covered, { message: `buttons under the toast at ${size.width}px` }).toEqual([]);
    await phoneShot(page, AREA, name);
  }
};

test('a toast stands above the buttons of an entry and of both forms, not on them', async () => {
  await main().getByRole('button', { name: /^GitHub deploy key/ }).tap();
  const entry = dialog('GitHub deploy key');
  await entry.getByRole('button', { name: 'Copy', exact: true }).tap();
  const toast = page.getByTestId('toasts').getByRole('status').filter({ hasText: 'Public key copied' });
  // A pointer on it keeps it there for the whole test.
  await toast.dispatchEvent('mouseover');
  await expectToastOffButtons(entry, '48-toast-on-an-entry');
  await entry.getByRole('button', { name: 'Edit' }).tap();
  const edit = dialog('Edit GitHub deploy key');
  await expectToastOffButtons(edit, '49-toast-on-edit');
  await edit.getByRole('button', { name: 'Cancel' }).tap();
  await entry.getByRole('tab', { name: 'Access' }).tap();
  await entry.getByRole('button', { name: 'Give access' }).tap();
  await expectToastOffButtons(entry, '50-toast-on-give-access');
  await entry.getByRole('button', { name: 'Close' }).tap();
  await expect(entry).toBeHidden();
  expect(await toastLift()).toBe('');

  await main().getByRole('button', { name: 'Add entry' }).tap();
  const add = dialog('Add an entry');
  await expectToastOffButtons(add, '51-toast-on-add-an-entry');
  // In a wide window the toast keeps its place at the lower left.
  const phone = page.viewportSize()!;
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByTestId('vault-panel').getByRole('button', { name: 'Add entry' })).toBeVisible();
  await expect.poll(toastLift).toBe('');
  await page.setViewportSize(phone);
  await expect.poll(toastLift).toMatch(/^\d+px$/);
  await add.getByRole('button', { name: 'Cancel' }).tap();
  await expect(add).toBeHidden();
  expect(await toastLift()).toBe('');
  await toast.getByRole('button', { name: /^Dismiss/ }).tap();
  await expect(toast).toBeHidden();
  expect(ctx.consoleErrors).toEqual([]);
});

/** Gives a wrong passphrase first, then the right one with the button `send`. */
const givePassphrase = async (scope: Locator, send: string) => {
  const field = scope.getByLabel('Passphrase', { exact: true });
  await field.fill('not the passphrase');
  await scope.getByRole('button', { name: send, exact: true }).tap();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription('That is not the passphrase. Try again.');
  await field.fill(PASSPHRASE);
  await scope.getByRole('button', { name: send, exact: true }).tap();
};

test('an entry is edited, and a new address takes the passphrase', async () => {
  const opened = invoker(page)('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).tap();
  await page.getByRole('button', { name: 'Trust project' }).tap();
  const { id: projectId } = (await opened) as { id: string };
  await giveAccess(page, { entry: 'GitHub deploy key', projectId, passphrase: PASSPHRASE });
  await expect(main().getByRole('button', { name: /^GitHub deploy key/ })).toContainText('oide and 1 agent');
  await main().getByRole('button', { name: /^GitHub deploy key/ }).tap();
  const entry = dialog('GitHub deploy key');
  await entry.getByRole('button', { name: 'Edit' }).tap();
  const form = dialog('Edit GitHub deploy key');
  await form.getByLabel('Note for agents').fill('Pushes to our GitHub repositories.');
  await expect(form.getByLabel('Passphrase')).toHaveCount(0);
  await form.getByRole('button', { name: 'Save' }).tap();
  await expect(entry.getByText('Saved.')).toBeVisible();

  await entry.getByRole('button', { name: 'Edit' }).tap();
  await form.getByLabel('Only these addresses').fill('ssh.github.com,');
  await expect(form.getByText('oide and 1 agent already have access. They can also use the key for ssh.github.com once you save.')).toBeVisible();
  await checkSheet(form, '21-edit');
  await page.goBack();
  await expectForFinger(dialog('Discard your changes?'), false);
  await dialog('Discard your changes?').getByRole('button', { name: 'Keep editing' }).tap();
  await givePassphrase(form, 'Save');
  await expect(entry.getByText('ssh.github.com', { exact: true })).toBeVisible();
});

test('its key is replaced with one oIDE makes, and a token with a pasted one', async () => {
  const entry = dialog('GitHub deploy key');
  const before = await entry.getByTestId('vault-public-key').innerText();
  await entry.getByRole('button', { name: 'Replace value…' }).tap();
  await checkSheet(dialog('Replace GitHub deploy key'), '22-replace-an-ssh-key', false);
  await dialog('Replace GitHub deploy key').getByRole('button', { name: 'Replace', exact: true }).tap();
  await expect(entry.getByText('New key made. Copy its public half to the server.')).toBeVisible();
  await expect(entry.getByTestId('vault-public-key')).not.toHaveText(before);
  await entry.getByRole('button', { name: 'Close' }).tap();

  await main().getByRole('button', { name: /^Sentry token/ }).tap();
  await dialog('Sentry token').getByRole('button', { name: 'Replace value…' }).tap();
  const replace = dialog('Replace Sentry token');
  await checkSheet(replace, '23-replace');
  await replace.getByLabel('New value').fill(`${MARKER}-2`);
  await replace.getByRole('button', { name: 'Replace', exact: true }).tap();
  await expect(dialog('Sentry token').getByText('Replaced. Access stays as it was.')).toBeVisible();
});

test('a value is shown until the page loses the focus, and copied', async () => {
  const entry = dialog('Sentry token');
  await entry.getByRole('button', { name: 'Show…' }).tap();
  const show = dialog('Show Sentry token?');
  await checkSheet(show, '24-show');
  await givePassphrase(show, 'Show');
  await expect(entry.getByText(`${MARKER}-2`, { exact: true })).toBeVisible();
  await checkSheet(entry, '25-shown', false);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await expect(entry.getByRole('img', { name: 'Hidden' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.outerHTML)).not.toContain('MARKER');

  await entry.getByRole('button', { name: 'Copy…' }).tap();
  const copy = dialog('Copy Sentry token?');
  await checkSheet(copy, '26-copy');
  await givePassphrase(copy, 'Copy');
  await expect(page.getByText('Copied. It is cleared from the clipboard after 60 seconds, if this page is still open.')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${MARKER}-2`);
  await entry.getByRole('button', { name: 'Close' }).tap();
});

const holders = (entry: Locator) => entry.getByRole('list', { name: 'Who has access' }).getByRole('listitem');

test('a project gets access and loses it again with a tap, also while an agent uses the entry', async () => {
  await addCommandToken(page);
  const [{ id: projectId }] = (await invoker(page)('projects.list', undefined)) as [{ id: string }];
  await main().getByRole('button', { name: new RegExp(`^${RELEASE}`) }).tap();
  const entry = dialog(RELEASE);
  await entry.getByRole('tab', { name: 'Access' }).tap();
  await expect(entry.getByText('Nobody has access')).toBeVisible();
  await checkSheet(entry, '40-nobody-has-access', false);
  await entry.getByRole('button', { name: 'Give access' }).tap();
  await checkSheet(entry, '41-give-a-project-access');
  await entry.getByText('Autopilot and scheduled agents too', { exact: true }).tap();
  await givePassphrase(entry, 'Give access');
  await expect(holders(entry)).toHaveText(/^All agents in oide.*AlwaysAutopilot and scheduled agents too$/);

  const watcher = await runWithToken(page, projectId, 'Watch the release', 'watch');
  await expect(holders(entry)).toHaveText(/in use now/, { timeout: 30_000 });
  await checkSheet(entry, '42-in-use-now', false);
  await entry.getByRole('button', { name: 'Revoke access for All agents in oide' }).tap();
  await expect(entry.getByText('Nobody has access')).toBeVisible();
  await expect(page.getByText(`All agents in oide can no longer use ${RELEASE}. 1 use under way was stopped.`)).toBeVisible();
  await toastsIn(page);
  await phoneShot(page, AREA, '43-revoked');
  await expectSaid(page, watcher, 'the user took the access back');

  await expectAsksAndDeny(page, await runWithToken(page, projectId, 'Publish version 1.14.3', 'publish'));
});

/** The page loaded again: a tab that has not given the passphrase yet. */
const newTab = async () => {
  // A sheet that just closed still goes a step back in the browser's history (lib/backStep.ts), which would end the loading.
  await expect.poll(() => page.evaluate(() => (history.state as { oideBackSteps?: number } | null)?.oideBackSteps ?? 0)).toBe(0);
  await page.reload();
  await goToScreen(page, 'Vault');
};

test('one agent gets access for its session once this tab has the passphrase', async () => {
  await dialog(RELEASE).getByRole('button', { name: 'Close' }).tap();
  await newTab();
  await main().getByRole('button', { name: new RegExp(`^${RELEASE}`) }).tap();
  const entry = dialog(RELEASE);
  await entry.getByRole('tab', { name: 'Access' }).tap();
  await entry.getByRole('button', { name: 'Give access' }).tap();
  await entry.getByRole('radio', { name: /^One agent/ }).tap();
  await entry.getByLabel('Agent', { exact: true }).selectOption({ label: 'Publish version 1.14.1 (oide)' });
  await expect(entry.getByLabel('Passphrase')).toHaveCount(0);
  await checkSheet(entry, '44-give-one-agent-access');
  await entry.getByRole('button', { name: 'Give access', exact: true }).tap();
  await expect(entry.getByText(/^oIDE runs on a server, so this needs your passphrase/)).toBeVisible();
  await checkSheet(entry, '45-confirm-this-tab');
  await givePassphrase(entry, 'Give access');
  await expect(holders(entry)).toHaveText(/^Publish version 1\.14\.1Agent in oide.*This session$/);
  await checkSheet(entry, '46-one-agent-has-access', false);
  await entry.getByRole('button', { name: 'Revoke access for Publish version 1.14.1' }).tap();
  await expect(entry.getByText('Nobody has access')).toBeVisible();
  await entry.getByRole('button', { name: 'Close' }).tap();

  await main().getByRole('button', { name: /^GitHub deploy key/ }).tap();
  const key = dialog('GitHub deploy key');
  await key.getByRole('tab', { name: 'Access' }).tap();
  await expect(holders(key)).toHaveCount(2);
  await checkSheet(key, '47-who-has-access', false);
  await key.getByRole('button', { name: 'Close' }).tap();
});

test('an entry is removed, once this tab has the passphrase, and it says who loses access', async () => {
  await newTab();
  await main().getByRole('button', { name: /^GitHub deploy key/ }).tap();
  await dialog('GitHub deploy key').getByRole('button', { name: 'Remove…' }).tap();
  const ask = dialog('Remove GitHub deploy key?');
  await expect(ask.getByText('oide and 1 agent lose access at once. The log is kept.')).toBeVisible();
  await checkSheet(ask, '27-remove', false);
  await ask.getByRole('button', { name: 'Remove entry' }).tap();
  const confirm = dialog('Confirm that it is you');
  await checkSheet(confirm, '27-remove-confirm');
  await givePassphrase(confirm, 'Continue');
  await expect(dialog('GitHub deploy key')).toBeHidden();
  await expect(main().getByRole('listitem')).toHaveCount(2);
  expect(ctx.consoleErrors).toEqual([]);
});

test('the log of an entry and of the whole Vault: a row opens, and filters', async () => {
  const service = await startService();
  try {
    const invoke = invoker(page);
    // Only a tab that gave the passphrase may answer an agent.
    await invoke('vault.confirmTab', { passphrase: PASSPHRASE });
    const [{ id: projectId }] = (await invoke('projects.list', undefined)) as [{ id: string }];
    await invoke('vault.addEntry', { name: 'npm publish token', note: 'For releases', hosts: [service.host], commands: [], value: { kind: 'token', token: MARKER } });
    const use = { projectId, entry: 'npm publish token', host: service.host };
    await useEntry(page, { ...use, title: 'Tidy the changelog', reason: 'I want to look at the last version.', decision: 'denied' });
    await useEntry(page, { ...use, title: 'Publish version 1.14.1', reason: 'Version 1.14.1 is tagged and all checks passed. Publishing it is the last step.', decision: 'session' });
    const logRow = (scope: Locator, name: string) => scope.locator('[data-log-row]').filter({ hasText: name });

    await main().getByRole('button', { name: /^npm publish token/ }).tap();
    const entry = dialog('npm publish token');
    await entry.getByRole('tab', { name: 'Log' }).tap();
    await expect(logRow(entry, 'Publishing it is the last step.')).toContainText('Answered 200');
    await checkSheet(entry, '28-log-of-an-entry', false);
    await entry.getByRole('button', { name: 'Close' }).tap();

    await main().getByRole('tab', { name: 'Log' }).tap();
    await expect(main().getByText('Checked: no row was changed or is missing.')).toBeVisible();
    await checkSheet(main(), '29-log-of-the-vault');
    await main().getByLabel('Agent', { exact: true }).selectOption({ label: 'Tidy the changelog' });
    await expect(main().locator('[data-log-row]')).toHaveCount(1);
    await checkSheet(main(), '30-filtered');
    await main().getByLabel('Agent', { exact: true }).selectOption({ label: 'All agents' });

    const row = logRow(main(), 'Publishing it is the last step.');
    await row.getByRole('button').tap();
    const open = main().locator('[data-log-row][data-open]');
    await expect(open).toContainText('Answered 200. oIDE added the credential to the request.');
    await checkSheet(main(), '31-an-open-row');
    await open.getByRole('button', { name: 'Revoke access for this agent' }).tap();
    await expect(open.getByRole('button', { name: /^Revoke access/ })).toHaveCount(0);
    await expect(logRow(main(), 'Revoked').first()).toContainText('by you, for Publish version 1.14.1');

    damageLog(ctx.userData);
    await main().getByRole('tab', { name: 'Entries' }).tap();
    await main().getByRole('tab', { name: 'Log' }).tap();
    await expect(main().getByRole('alert')).toContainText(/At least one row (at|between) .+ was changed or removed outside oIDE\./);
    await checkSheet(main(), '32-a-damaged-log');
    expect(await page.evaluate(() => document.documentElement.outerHTML)).not.toContain('MARKER');
    expect(ctx.consoleErrors).toEqual([]);
  } finally {
    service.close();
  }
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

/** An agent asks, and the person answers in Focus (wiki screen-focus.md › The Vault request). On a server of its own. */
test.describe('an agent asks for an entry', () => {
  const ASKED = 'vault-approve';
  const LONG = `npm publish ${Array.from({ length: 80 }, (_, i) => `--tag-${i + 1}=value-${i + 1}`).join(' ')} --the-last-word`;
  let own: LaunchedWebApp;
  let made: { dir: string; repo: string };
  let projectId: string;

  const invoke = (command: string, input?: unknown) => invoker(own.page)(command, input);
  const card = () => own.page.getByRole('main').getByRole('group', { name: 'Vault request' });
  const sheet = (name: string) => own.page.getByRole('dialog', { name, exact: true });
  const line = (name: string) => own.page.getByRole('main').getByRole('button', { name });
  const shot = async (name: string) => {
    for (const close of await own.page.getByRole('button', { name: /^Dismiss: / }).all()) await close.tap({ timeout: 1000 }).catch(() => undefined);
    await phoneShot(own.page, ASKED, name);
  };
  /** Starts the agent and opens it, as from a notification. */
  const ask = async (title: string, asked: Asked) => {
    const id = await askAs(invoke, projectId, title, asked);
    // The list moves when the new agent comes in, so a tap can land on the row beside it.
    await expect(async () => {
      await goToScreen(own.page, 'Agents');
      await own.page.getByRole('main').getByRole('button', { name: new RegExp(`^${title}`) }).first().tap({ timeout: 5000 });
      await expect(own.page.getByRole('heading', { name: title, exact: true, level: 1 })).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20_000 });
    await expect(card()).toBeVisible({ timeout: 30_000 });
    return id;
  };

  test.beforeAll(async () => {
    made = makeRepo();
    own = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: made.repo, OIDE_WEB_START_PATH: made.repo, ...SHORT_WAIT_ENV, ...knownServer(made.dir) }, { phone: true });
    const opened = invoke('projects.open', {});
    await own.page.getByRole('button', { name: 'Select this folder' }).tap();
    await own.page.getByRole('button', { name: 'Trust project' }).tap();
    projectId = ((await opened) as { id: string }).id;
    await makeEntries(invoke, { server: true });
    // A tab that has not given the passphrase yet.
    await own.page.reload();
  });
  test.afterAll(async () => {
    await own?.close();
    if (made) await rm(made.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });

  test('reads the whole request and allows it, with the passphrase the first time', async () => {
    const id = await ask('Publish version 1.14.1', { command: LONG });
    await expect(card()).toContainText('Reason, in the agent’s own words');
    await expect(card()).toContainText('oIDE runs the command and removes the token from its output.');
    await expect(card().getByRole('button', { name: /^Allow once/ })).toBeInViewport({ ratio: 1 });
    await expect(card().getByRole('button', { name: /^Deny/ })).toBeInViewport({ ratio: 1 });
    await expectForFinger(card(), false);
    await shot('1-a-long-command');
    await press(card(), 'Show all', true);
    await sheet('Command').getByText('--the-last-word').scrollIntoViewIfNeeded();
    await expect(sheet('Command').getByText('--the-last-word')).toBeInViewport();
    await shot('2-the-whole-command');
    await sheet('Command').getByRole('button', { name: 'Close' }).tap();

    await press(card(), /^Allow once/, true);
    await expectForFinger(sheet('Confirm that it is you'));
    await shot('3-confirm');
    await sheet('Confirm that it is you').getByLabel('Passphrase').fill(PASSPHRASE);
    await sheet('Confirm that it is you').getByRole('button', { name: 'Allow once' }).tap();
    expect(await saidBy(invoke, id)).toContain('You can use');
    await expect(line('Vault npm publish token, allowed once')).toBeVisible();
    await shot('4-allowed-once');
  });

  test('a command, a use outside the entry, a web request and an SSH host fit, and are answered', async () => {
    let id = await ask('Publish 1.15.0', { command: 'npm publish --access public' });
    await expectForFinger(card(), false);
    await shot('5-a-command');
    await press(card(), 'Always…', true);
    await sheet(`Always allow ${TOKEN}?`).getByRole('radio', { name: /All agents in/ }).tap();
    await expectForFinger(sheet(`Always allow ${TOKEN}?`));
    await shot('6-always');
    await sheet(`Always allow ${TOKEN}?`).getByRole('button', { name: 'Cancel' }).tap();
    await press(card(), /^Deny/, true);
    expect(await saidBy(invoke, id)).toContain('was denied');
    await shot('7-denied');

    id = await ask('Copy the package', { host: 'uploads.example.net' });
    await expect(card()).toContainText('Not one of this entry’s addresses');
    await shot('8-outside-the-entry');
    await press(card(), /^Deny/, true);
    await saidBy(invoke, id);

    id = await ask('Look up the package', { method: 'PUT', url: 'https://registry.npmjs.org/oide?write=true' });
    await expect(card()).toContainText('PUT https://registry.npmjs.org/oide?write=true');
    await shot('9-a-web-request');
    await press(card(), /^Deny/, true);
    await saidBy(invoke, id);

    id = await ask('Check staging', { entry: KEY, host: 'staging.example.com' });
    await expect(card()).toContainText('From a known_hosts file');
    await shot('10-an-ssh-host');
    await press(card(), 'This session', true);
    expect(await saidBy(invoke, id)).toContain('for the rest of this session');
  });

  test('a locked vault offers Unlock; after an ended turn the request is still there', async () => {
    await invoke('vault.lock');
    let id = await ask('Asks while it is locked', { command: 'npm publish' });
    await expect(card()).toContainText('The vault is locked');
    await expectForFinger(card(), false);
    await shot('11-locked');
    await press(card(), 'Unlock', true);
    await sheet('Unlock the vault').getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
    await sheet('Unlock the vault').getByRole('button', { name: 'Unlock' }).tap();
    await expect(card()).toContainText('npm publish');
    await press(card(), /^Deny/, true);
    await saidBy(invoke, id);

    writeFileSync(join(own.userData, 'short-wait'), '');
    id = await ask('Publish when I am away', { command: 'npm publish --tag next' });
    await saidBy(invoke, id);
    await expect(card()).toContainText('The agent has ended its turn and uses no running slot.');
    await expectForFinger(card(), false);
    await shot('12-the-turn-ended');
    await press(card(), /^Deny/, true);
    await expect(card()).toBeHidden();
  });

  test('a research agent asks in its record; the person gets there from Artifacts and allows it', async () => {
    const title = 'Research: Is staging on the newest release?';
    const view = own.page.getByRole('region', { name: `${title} (open)` });
    const request = view.getByRole('group', { name: 'Vault request' });
    const { agent } = (await invoke('artifacts.startResearch', {
      projectId,
      question: `Is staging on the newest release?\n${toolCall('vault_ask', { entry: KEY, host: 'staging.example.com', reason: 'I compare the version on the server.' })}`,
      source: 'artifacts',
    })) as { agent: { id: string } };
    await goToScreen(own.page, 'Agents');
    const artifacts = own.page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Artifacts: an artifact agent needs you' });
    await expect(artifacts).toBeVisible({ timeout: 30_000 });
    // The ten minutes are two seconds here: the turn is over, and the mark stays for the request that is still open.
    await saidBy(invoke, agent.id);
    await expect(artifacts).toBeVisible();
    await shot('13-research-needs-you');
    await artifacts.tap();
    await expect(view).toBeVisible();
    await expect(request).toContainText(`Wants to use ${KEY}`);
    await expect(request).toContainText('I compare the version on the server.');
    await expectForFinger(request, false);
    for (const answer of [/^Allow once/, /^Deny/]) {
      await request.getByRole('button', { name: answer }).scrollIntoViewIfNeeded();
      await expect(request.getByRole('button', { name: answer })).toBeInViewport({ ratio: 1 });
    }
    await shot('14-research-asks');
    await press(request, 'This session', true);
    await expect(request).toBeHidden();
    await expect(view.getByText(`oIDE told the agent that it can use ${KEY} now`)).toBeVisible();
    await shot('15-research-allowed');
  });
});
