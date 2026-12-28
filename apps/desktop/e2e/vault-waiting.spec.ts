import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';
import type { Invoke } from './autopilot-setup';
import { expectFingerSize, expectInReach, goToScreen, phoneShot } from './phone';
import { askAs, KEY, knownServer, makeEntries, PASSPHRASE, press, saidBy, SHORT_WAIT, SHORT_WAIT_ENV, TOKEN } from './vault-ask';
import { invoker, makeRepo } from './vault-setup';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * Agents that wait for the Vault, and the person who has to notice (wiki screen-wall.md › What clears the most, desktop-shell.md
 * › Status bar): one card for a locked Vault after a restart, the unlock from it, and what the message then says. On the
 * desktop app and, by tapping only, on a phone.
 */

const ASKS = 'Publish version 1.14.1';
const WAIT = ['Nightly staging check', 'Retry the failed uploads'];
const MESSAGE = 'Vault unlocked. 2 agents carry on. 1 needs your answer.';

/**
 * Three agents whose turn is over: one asked while the Vault was open, for an entry it has no access to, and two asked while it was
 * locked, for one their project always has. `shortWait` makes the ten minutes they wait two seconds.
 */
async function threeWait(page: Page, projectId: string, shortWait: () => unknown, server = false): Promise<string[]> {
  const invoke: Invoke = invoker(page);
  await makeEntries(invoke, { server });
  const { entries } = (await invoke('vault.listEntries', undefined)) as { entries: Array<{ id: string; name: string }> };
  await invoke('vault.giveAccess', { how: 'always', entry: entries.find((e) => e.name === TOKEN)!.id, to: { kind: 'project', id: projectId }, passphrase: PASSPHRASE });
  await shortWait();
  const asks = await askAs(invoke, projectId, ASKS, { entry: KEY, host: 'staging.example.com', reason: 'The release is tagged. I check the server first.' });
  await saidBy(invoke, asks);
  await invoke('vault.lock', undefined);
  const wait: string[] = [];
  for (const title of WAIT) wait.push(await askAs(invoke, projectId, title, { command: 'npm publish', reason: `${title}: it needs the registry.` }));
  for (const id of wait) await saidBy(invoke, id);
  return [asks, ...wait];
}

const cards = (page: Page) => page.getByRole('region', { name: 'What clears the most' }).getByRole('listitem');
const vaultCard = (page: Page) => cards(page).filter({ hasText: /^Vault locked/ });
const askCard = (page: Page) => cards(page).filter({ hasText: `1 wants ${KEY}` });
const unlockDialog = (page: Page) => page.getByRole('dialog', { name: 'Unlock the vault', exact: true });
const footer = (page: Page) => page.getByRole('contentinfo');
const request = (page: Page) => page.getByRole('main').getByRole('group', { name: 'Vault request' });

test.describe('on the desktop', () => {
  test.describe.configure({ mode: 'serial', timeout: 120_000 });

  const OUT = resolve(import.meta.dirname, '../test-results/vault-waiting');
  let ctx: LaunchedApp;
  let page: Page;
  let userData: string;
  let dir: string;
  let env: Record<string, string>;
  let projectId: string;

  const start = async () => {
    ctx = await launchApp(env, { userData });
    page = ctx.page;
    await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 800));
  };
  const go = (screen: 'Agents' | 'Vault') => page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: new RegExp(`^${screen}($|:)`) }).click();
  const shot = async (name: string, toasts = false) => {
    mkdirSync(OUT, { recursive: true });
    if (!toasts) for (const close of await page.getByRole('button', { name: /^Dismiss: / }).all()) await close.click({ timeout: 1000 }).catch(() => undefined);
    await page.screenshot({ path: join(OUT, `${name}-1280x800.png`) });
  };

  test.beforeAll(async () => {
    userData = mkdtempSync(join(tmpdir(), 'oide-e2e-vault-waiting-'));
    const made = makeRepo();
    dir = made.dir;
    env = { OIDE_VAULT_PREVIEW: '1', OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_CONFIRM: 'accept', OIDE_E2E_OPEN_PATHS: made.repo, ...knownServer(dir) };
    await start();
    projectId = ((await invoker(page)('projects.open', { path: made.repo })) as { id: string }).id;
  });
  test.afterAll(async () => {
    await ctx?.close();
    for (const path of [userData, dir]) if (path) await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  });

  test('without a Vault nothing says a word about it', async () => {
    await go('Agents');
    await expect(footer(page)).toBeVisible();
    await expect(footer(page)).not.toContainText('Vault');
    await expect(vaultCard(page)).toHaveCount(0);
  });

  test('three agents wait and oIDE restarts: one card says so, and the status bar on every screen', async () => {
    await threeWait(page, projectId, () => ctx.app.evaluate((_electron, code) => void (0, eval)(code), SHORT_WAIT));
    // Until the restart oIDE knows why each one waits.
    await go('Vault');
    await expect(page.getByRole('region', { name: 'Waiting for the vault · 3' })).toContainText(`${WAIT[0]}: it needs the registry.`);
    await shot('0-locked-vault-with-reasons');
    await ctx.close();
    await start();

    await expect(vaultCard(page)).toHaveCount(1);
    await expect(vaultCard(page).getByRole('heading')).toHaveText('Vault locked, 3 agents wait');
    await expect(askCard(page)).toHaveCount(0);
    await expect(footer(page).getByRole('button', { name: 'Vault locked · 3 waiting' })).toBeVisible();
    // No entry is named while it is locked.
    await expect(page.locator('body')).not.toContainText(KEY);
    await shot('1-locked-wall');

    await go('Vault');
    const waiting = page.getByRole('region', { name: 'Waiting for the vault · 3' });
    await expect(waiting.getByRole('listitem')).toHaveCount(3);
    await shot('2-locked-vault');
    await footer(page).getByRole('button', { name: 'Vault locked · 3 waiting' }).click();
    await expect(unlockDialog(page)).toBeVisible();
    await unlockDialog(page).getByRole('button', { name: 'Cancel' }).click();
  });

  test('unlocked from the card: the message has the right numbers, and who is left asks', async () => {
    await go('Agents');
    await vaultCard(page).getByRole('button', { name: /^Unlock/ }).click();
    await expect(unlockDialog(page)).toBeVisible();
    await shot('3-unlock');
    await unlockDialog(page).getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('region', { name: 'Notifications' }).getByText(MESSAGE)).toBeVisible();
    await shot('4-unlocked', true);

    await expect(vaultCard(page)).toHaveCount(0);
    await expect(footer(page)).not.toContainText('Vault locked');
    await expect(askCard(page)).toHaveCount(1);
    await expect(askCard(page).getByRole('button', { name: /Allow|Deny/ })).toHaveCount(0);
    await shot('5-ask-wall');
  });

  test('the Vault shows the request above the entries, and Answer opens it in Focus', async () => {
    await go('Vault');
    const waiting = page.getByRole('region', { name: 'Waiting for you · 1' });
    await expect(waiting).toContainText(`Wants ${KEY} for`);
    await shot('6-in-vault');
    await waiting.getByRole('button', { name: `Answer ${ASKS}` }).click();
    await expect(request(page)).toContainText('The agent has ended its turn and uses no running slot.');
    await expect(page.getByRole('complementary', { name: 'Other agents' }).getByRole('heading', { name: /^Needs you/ })).toBeVisible();
    await shot('7-ended');

    await go('Agents');
    await page.keyboard.press('Escape');
    // By keyboard: a mouse click counts only once the cards have stopped moving.
    await askCard(page).getByRole('button', { name: /^Answer/ }).press('Enter');
    await expect(request(page)).toBeVisible();
    await press(request(page), /^Deny/);
    await expect(request(page)).toBeHidden();
  });

  test('locked with nobody waiting is a quiet card, and nothing in the status bar', async () => {
    const waits = async () => ((await invoker(page)('agents.list', undefined)) as Array<{ vaultWait?: unknown }>).filter((a) => a.vaultWait).length;
    await expect.poll(waits, { timeout: 30_000 }).toBe(0);
    await invoker(page)('vault.lock', undefined);
    await go('Agents');
    await page.keyboard.press('Escape');
    await expect(vaultCard(page)).toContainText('No agent waits for it yet.');
    await expect(footer(page)).not.toContainText('Vault locked');
    await shot('8-locked-nobody-waits');
    expect(ctx.consoleErrors).toEqual([]);
  });
});

test.describe('on a phone, by tapping only', () => {
  test.describe.configure({ mode: 'serial', timeout: 120_000 });

  const AREA = 'vault-waiting';
  let ctx: LaunchedWebApp;
  let page: Page;
  let dir: string;

  /** Toasts would hide what the picture is for. */
  const clear = async () => {
    for (const close of await page.getByRole('button', { name: /^Dismiss: / }).all()) await close.dispatchEvent('click', undefined, { timeout: 1000 }).catch(() => undefined);
    await expect(page.getByRole('button', { name: /^Dismiss: / })).toHaveCount(0);
  };
  const more = () => page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: /^More/ });

  test.beforeAll(async () => {
    const made = makeRepo();
    dir = made.dir;
    ctx = await launchWebApp({ OIDE_VAULT_PREVIEW: '1', OIDE_WEB_BROWSE_ROOT: made.repo, OIDE_WEB_START_PATH: made.repo, ...knownServer(dir), ...SHORT_WAIT_ENV }, { phone: true });
    page = ctx.page;
    const opened = invoker(page)('projects.open', {});
    await page.getByRole('button', { name: 'Select this folder' }).tap();
    await page.getByRole('button', { name: 'Trust project' }).tap();
    const { id } = (await opened) as { id: string };
    await threeWait(page, id, () => writeFileSync(join(ctx.userData, 'short-wait'), ''), true);
    await goToScreen(page, 'Vault');
    await expect(page.getByRole('region', { name: 'Waiting for the vault · 3' })).toContainText(`${WAIT[0]}: it needs the registry.`);
    await clear();
    await phoneShot(page, AREA, '0-locked-vault-with-reasons');
    await ctx.restart();
    page = ctx.page;
  });
  test.afterAll(async () => {
    await ctx?.close();
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });

  test('the locked Vault is on the Agents screen, and in More', async () => {
    await expect(vaultCard(page).getByRole('heading')).toHaveText('Vault locked, 3 agents wait');
    await expect(vaultCard(page)).toBeInViewport({ ratio: 1 });
    await expectFingerSize(vaultCard(page).getByRole('button', { name: /^Unlock/ }));
    await phoneShot(page, AREA, '1-locked-wall');

    await expect(more()).toHaveAccessibleName('More: something in Status needs you');
    await more().tap();
    await page.getByRole('dialog', { name: 'More' }).getByRole('button', { name: /^Status/ }).tap();
    const status = page.getByRole('dialog', { name: 'Status' });
    await expect(status).toContainText('Vault locked · 3 waiting');
    await expectFingerSize(status.getByRole('button', { name: 'Unlock…' }));
    await phoneShot(page, AREA, '2-status');
    await status.getByRole('button', { name: 'Unlock…' }).tap();
    await expect(unlockDialog(page)).toBeVisible();
    await unlockDialog(page).getByRole('button', { name: 'Cancel' }).tap();

    await goToScreen(page, 'Vault');
    await expect(page.getByRole('region', { name: 'Waiting for the vault · 3' }).getByRole('listitem')).toHaveCount(3);
    await expectInReach(page.getByRole('main'));
    await phoneShot(page, AREA, '3-locked-vault');
  });

  test('unlocked from the card on Agents', async () => {
    await goToScreen(page, 'Agents');
    await vaultCard(page).getByRole('button', { name: /^Unlock/ }).tap();
    await expectInReach(unlockDialog(page));
    await phoneShot(page, AREA, '4-unlock');
    await unlockDialog(page).getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
    await unlockDialog(page).getByRole('button', { name: 'Unlock' }).tap();
    await expect(page.getByRole('region', { name: 'Notifications' }).getByText(MESSAGE)).toBeVisible();
    await phoneShot(page, AREA, '5-unlocked');
    await expect(vaultCard(page)).toHaveCount(0);
    await expect(askCard(page)).toHaveCount(1);
    await clear();
    await phoneShot(page, AREA, '6-ask-wall');
  });

  test('the request is in the Vault, and Answer opens it', async () => {
    await goToScreen(page, 'Vault');
    const answer = page.getByRole('region', { name: 'Waiting for you · 1' }).getByRole('button', { name: `Answer ${ASKS}` });
    await expectFingerSize(answer);
    await clear();
    await phoneShot(page, AREA, '7-in-vault');
    await answer.tap();
    await expect(request(page)).toContainText('The agent has ended its turn');
    await clear();
    await phoneShot(page, AREA, '8-ended');
    expect(ctx.consoleErrors).toEqual([]);
  });
});
