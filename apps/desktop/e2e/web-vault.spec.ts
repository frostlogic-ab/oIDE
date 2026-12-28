import { rm } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { invoker } from './autopilot-setup';
import { askAs, makeEntries, PASSPHRASE, press, saidBy, TOKEN } from './vault-ask';
import { phoneShot } from './phone';
import { makeRepo } from './vault-setup';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * A Vault request in a browser, on the built web server: the first Allow in a tab asks who is there (ADR 0068), the next
 * one does not, and another tab asks again. The answers themselves: vault-approve.spec.ts.
 */

let ctx: LaunchedWebApp;
let dir: string;
let projectId: string;
let asked = 0;

test.describe.configure({ mode: 'serial', timeout: 90_000 });
const invoke = (command: string, input?: unknown) => invoker(ctx.page)(command, input);
const card = (page: Page) => page.getByRole('main').getByRole('group', { name: 'Vault request' });
const confirm = (page: Page) => page.getByRole('dialog', { name: 'Confirm that it is you' });

/** An agent that asks, open in Focus in this tab. */
async function ask(page: Page): Promise<string> {
  const title = `Publish ${++asked}`;
  const id = await askAs(invoke, projectId, title, { command: `npm publish --tag v${asked}` });
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Agents', exact: true }).click();
  await page.getByRole('main').getByRole('button', { name: new RegExp(`^${title}`) }).first().click();
  await expect(card(page)).toContainText(`--tag v${asked}`, { timeout: 30_000 });
  return id;
}

test.beforeAll(async () => {
  const made = makeRepo();
  dir = made.dir;
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: made.repo, OIDE_WEB_START_PATH: made.repo });
  const opened = invoke('projects.open', {});
  await ctx.page.getByRole('button', { name: 'Select this folder' }).click();
  await ctx.page.getByRole('button', { name: 'Trust project' }).click();
  projectId = ((await opened) as { id: string }).id;
});
test.afterAll(async () => {
  await ctx?.close();
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

test('a fresh server has the Vault directly under Source control, with no vault in it', async () => {
  const { page } = ctx;
  const rail = page.getByRole('navigation', { name: 'Primary' });
  await expect(rail.getByRole('button', { name: 'Vault', exact: true })).toBeVisible();
  const names = await rail.getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')));
  expect(names[names.indexOf('Source control') + 1]).toBe('Vault');
  await rail.getByRole('button', { name: 'Vault', exact: true }).click();
  await expect(page.getByText('No vault yet')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create vault…' })).toBeVisible();

  await makeEntries(invoke, { server: true });
  // A tab that has not given the passphrase yet.
  await page.reload();
});

test('the first Allow in a tab asks for the passphrase, and says what it allows', async () => {
  const { page } = ctx;
  const id = await ask(page);
  await press(card(page), /^Allow once/);
  await expect(confirm(page)).toContainText(`Allow once: ${TOKEN}`);
  await expect(confirm(page)).toContainText('Publish 1');
  await expect(confirm(page)).toContainText('npm publish --tag v1');
  await expect(confirm(page).getByLabel('Passphrase')).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });
  await phoneShot(page, 'vault-approve', '7-confirm');
  await page.keyboard.type('not the passphrase');
  await page.keyboard.press('Enter');
  await expect(confirm(page)).toContainText('That is not the passphrase. Try again.');
  await page.keyboard.type(PASSPHRASE);
  await page.keyboard.press('Enter');
  await expect(confirm(page)).toBeHidden();
  expect(await saidBy(invoke, id)).toContain('You can use');
});

test('the second does not', async () => {
  const { page } = ctx;
  const id = await ask(page);
  await press(card(page), 'This session');
  expect(await saidBy(invoke, id)).toContain('for the rest of this session');
  await expect(confirm(page)).toBeHidden();
});

test('a second tab asks again, and Deny needs no passphrase there', async () => {
  const tab = await ctx.openTab();
  const id = await ask(tab);
  await press(card(tab), /^Allow once/);
  await expect(confirm(tab)).toBeVisible();
  await confirm(tab).getByRole('button', { name: 'Cancel' }).click();
  await press(card(tab), /^Deny/);
  expect(await saidBy(invoke, id)).toContain('was denied');
  await tab.close();
  // An answer without the proof is an error of the command, which the browser may log; nothing else is.
  expect(ctx.consoleErrors.filter((e) => !e.includes('/_oide/invoke'))).toEqual([]);
});

test('agents whose call still waits when the server stops wait on after the restart, but not one the person stopped', async () => {
  type Listed = { id: string; vaultWait?: { requestId?: string; locked: boolean; noAnswer?: boolean } };
  const wait = async (id: string) => ((await invoke('agents.list')) as Listed[]).find((a) => a.id === id)?.vaultWait;
  const waits = (id: string) => expect.poll(() => wait(id), { timeout: 30_000 });
  const open = await askAs(invoke, projectId, 'Quit open', { command: 'npm publish --tag open' });
  const stopped = await askAs(invoke, projectId, 'Quit stopped', { command: 'npm publish --tag stopped' });
  for (const id of [open, stopped]) await waits(id).toMatchObject({ requestId: expect.any(String) as string });
  const { requestId } = (await wait(open))!;
  await invoke('agents.stop', { agentId: stopped });
  await waits(stopped).toBeUndefined();
  await invoke('vault.lock');
  const locked = await askAs(invoke, projectId, 'Quit locked', { command: 'npm publish --tag locked' });
  await waits(locked).toMatchObject({ locked: true });

  await ctx.restart();
  expect(await wait(open)).toMatchObject({ requestId, locked: true, noAnswer: true });
  expect(await wait(locked)).toMatchObject({ locked: true, noAnswer: true });
  expect(await wait(stopped)).toBeUndefined();

  await ctx.page.getByRole('contentinfo').getByRole('button', { name: /vault/i }).click();
  const dialog = ctx.page.getByRole('dialog', { name: 'Unlock the vault' });
  await expect(dialog).toContainText('2 agents wait for the vault.');
  await dialog.getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
  await dialog.getByRole('button', { name: 'Unlock' }).click();
  await expect(dialog).toBeHidden();
  expect(await wait(open)).toMatchObject({ requestId, locked: false });
  await invoke('vault.answerRequest', { id: requestId, decision: 'denied' });
  await waits(open).toBeUndefined();
});

test('a vault nobody can open is removed on its locked screen, with no passphrase, and a new one can be made', async () => {
  const { page } = ctx;
  await invoke('vault.lock');
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Vault', exact: true }).click();
  const remove = page.getByRole('main').getByRole('button', { name: 'Remove this vault…' });
  await expect(remove).toBeVisible();
  await phoneShot(page, 'vault-remove', '1-locked');
  await remove.click();
  const dialog = page.getByRole('dialog', { name: 'Remove this vault?' });
  await expect(dialog.getByLabel('Type remove to confirm')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('Type remove to go on.');
  await page.keyboard.type('remove');
  await phoneShot(page, 'vault-remove', '2-dialog');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(dialog.getByRole('button', { name: 'Remove vault' })).toBeInViewport();
  await phoneShot(page, 'vault-remove', '3-dialog-on-a-phone');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.keyboard.press('Enter');
  await expect(page.getByText('No vault yet')).toBeVisible();
  await expect(page.getByTestId('toasts')).toContainText('removed-vault');
  await expect(page.getByRole('button', { name: 'Create vault…' })).toBeVisible();
  await makeEntries(invoke, { server: true });
});
