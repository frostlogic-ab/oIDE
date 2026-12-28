import { mkdirSync, mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, openTiles, type LaunchedApp } from './app';
import { invoker } from './autopilot-setup';
import { askAs, KEY, knownServer, makeEntries, PASSPHRASE, press, saidBy, SHORT_WAIT, TOKEN, type Asked } from './vault-ask';
import { makeRepo } from './vault-setup';

/**
 * An agent asks for an entry of the Vault, and the person answers in Focus (wiki screen-focus.md › The Vault request), on
 * the desktop app with the fake CLI. In a browser: web-vault.spec.ts. On a phone: phone-vault.spec.ts.
 */

const OUT = resolve(import.meta.dirname, '../test-results/vault-approve');
const LONG = `npm publish ${Array.from({ length: 80 }, (_, i) => `--tag-${i + 1}=value-${i + 1}`).join(' ')} --the-last-word`;

let ctx: LaunchedApp;
let page: Page;
let userData: string;
let dir: string;
let repo: string;
let projectId: string;

test.describe.configure({ mode: 'serial', timeout: 90_000 });
const invoke = (command: string, input?: unknown) => invoker(page)(command, input);
const card = () => page.getByRole('main').getByRole('group', { name: 'Vault request' });
const dialog = (name: string) => page.getByRole('dialog', { name, exact: true });
const shot = async (name: string) => {
  mkdirSync(OUT, { recursive: true });
  // A toast would hide what the picture is for.
  for (const close of await page.getByRole('button', { name: /^Dismiss: / }).all()) await close.click({ timeout: 1000 }).catch(() => undefined);
  await page.screenshot({ path: join(OUT, `${name}-1280x800.png`) });
};
/** The line of the agent's call in its transcript. */
const line = (result: string | RegExp) => page.getByRole('main').getByRole('button', { name: result });
const start = async (title: string, asked: Asked, more?: Record<string, unknown>) => {
  const id = await askAs(invoke, projectId, title, asked, more);
  await openTiles(page);
  const tile = page.locator(`[data-agent-id="${id}"]`);
  await expect(tile.getByRole('note', { name: 'Vault request' })).toBeVisible({ timeout: 30_000 });
  return { id, tile };
};
/** From its tile on the Wall, as a person gets there. */
const startAndOpen = async (title: string, asked: Asked, more?: Record<string, unknown>) => {
  const { id, tile } = await start(title, asked, more);
  await tile.getByRole('button', { name: `Answer the vault request of ${title}` }).click();
  await expect(card()).toBeVisible();
  return id;
};

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'oide-e2e-vault-approve-'));
  ({ dir, repo } = makeRepo());
  ctx = await launchApp({ OIDE_VAULT_PREVIEW: '1', OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_CONFIRM: 'accept', OIDE_E2E_OPEN_PATHS: repo, ...knownServer(dir) }, { userData });
  page = ctx.page;
  await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 800));
  await invoke('settings.update', { patch: { claude: { allowBypass: true }, agents: { maxRunning: 6 } } });
  projectId = ((await invoke('projects.open', { path: repo })) as { id: string }).id;
  await makeEntries(invoke);
});
test.afterAll(async () => {
  await ctx?.close();
  for (const path of [userData, dir]) if (path) await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('the Wall shows the request and answers nothing; Allow once in Focus lets it through', async () => {
  const { id, tile } = await start('Publish version 1.14.1', { command: 'npm publish --access public' });
  await expect(tile.getByRole('note', { name: 'Vault request' })).toContainText(`Wants to use ${TOKEN}`);
  await expect(tile.getByRole('button', { name: /Allow|Deny/ })).toHaveCount(0);
  await shot('1-wall');
  await tile.focus();
  await page.keyboard.press('y');
  await tile.getByRole('button', { name: /^Answer/ }).click();
  await expect(card()).toContainText('Reason, in the agent’s own words');
  await expect(card()).toContainText('npm publish --access public');
  await expect(card().getByRole('button', { name: /^Allow once/ })).not.toHaveAttribute('aria-disabled');
  await expect(line(/^Vault npm publish token.*waiting/)).toBeVisible();
  await shot('2-a-command');
  await page.keyboard.press('y');
  expect(await saidBy(invoke, id)).toContain(`You can use ${TOKEN} for npm publish --access public, once.`);
  await expect(line('Vault npm publish token, allowed once')).toBeVisible();
  await expect(card()).toBeHidden();
  await shot('3-allowed-once');
});

test('Deny tells the agent, and a use outside the entry can only be allowed once or denied', async () => {
  const id = await startAndOpen('Copy the package', { host: 'uploads.example.net' });
  await expect(card()).toContainText('Not one of this entry’s addresses (registry.npmjs.org).');
  await expect(card().getByRole('button')).toHaveText([/^Allow once/, /^Deny/]);
  await expect(card().getByRole('button', { name: /^Deny/ })).not.toHaveAttribute('aria-disabled');
  await shot('4-outside-the-entry');
  await press(card(), /^Deny/);
  expect(await saidBy(invoke, id)).toContain(`${TOKEN} was denied.`);
  await expect(line('Vault npm publish token, denied')).toBeVisible();
  await shot('5-denied');
});

test('This session, for an SSH host', async () => {
  const id = await startAndOpen('Check staging', { entry: KEY, host: 'staging.example.com', reason: 'The deploy says it is done. I look at the log on the server.' });
  await expect(card()).toContainText('oIDE signs the connection. The agent does not see the key.');
  await expect(card().getByRole('button', { name: 'This session' })).not.toHaveAttribute('aria-disabled');
  await expect(card()).toContainText('Server key');
  await shot('6-an-ssh-host');
  await press(card(), 'This session');
  expect(await saidBy(invoke, id)).toContain('for the rest of this session');
  await expect(page.getByRole('complementary', { name: 'Inspector' }).getByText(`${KEY}, this session`)).toBeVisible();
  await shot('7-allowed-for-this-session');
});

test('a very long command is read in full before it is answered', async () => {
  const id = await startAndOpen('A long command', { command: LONG, reason: 'Line one.\n\u202Eand a hidden mark' });
  await expect(card()).toContainText('[U+202E]');
  await press(card(), 'Show all');
  await expect(dialog('Command')).toContainText('--the-last-word');
  await dialog('Command').getByText('--the-last-word').scrollIntoViewIfNeeded();
  await shot('8-the-whole-command');
  await dialog('Command').getByRole('button', { name: 'Close' }).click();
  await shot('9-a-long-command');
  await press(card(), /^Deny/);
  await saidBy(invoke, id);
});

test('a locked vault offers Unlock, and then shows the request', async () => {
  await invoke('vault.lock');
  const id = await askAs(invoke, projectId, 'Asks while it is locked', { url: 'https://registry.npmjs.org/-/whoami' });
  await openTiles(page);
  await expect(page.locator(`[data-agent-id="${id}"]`).getByText('The vault is locked.')).toBeVisible({ timeout: 30_000 });
  await shot('10-locked-on-the-wall');
  await page.locator(`[data-agent-id="${id}"]`).getByRole('button', { name: /^Answer/ }).click();
  await expect(card()).toContainText('The vault is locked');
  await shot('11-locked');
  await press(card(), 'Unlock');
  await dialog('Unlock the vault').getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
  await page.keyboard.press('Enter');
  await expect(card()).toContainText('The agent chose its headers and body, which are not shown here, and sees only the answer.');
  await expect(card().getByRole('button', { name: /^Allow once/ })).not.toHaveAttribute('aria-disabled');
  await shot('12-a-web-request');
  await press(card(), /^Deny/);
  await saidBy(invoke, id);
});

for (const mode of ['auto', 'bypassPermissions']) {
  test(`the request shows in ${mode} mode too`, async () => {
    const id = await startAndOpen(`In ${mode}`, { command: 'npm publish --dry-run' }, { mode });
    const agents = (await invoke('agents.list')) as Array<{ id: string; mode: string; status: string }>;
    expect(agents.find((a) => a.id === id)).toMatchObject({ mode, status: 'needs-permission' });
    await press(card(), /^Deny/);
    expect(await saidBy(invoke, id)).toContain('was denied');
  });
}

test('after ten minutes the agent ends its turn; the request stays, and the answer still counts', async () => {
  await ctx.app.evaluate((_electron, code) => void (0, eval)(`globalThis.usualTimeout = globalThis.setTimeout; ${code}`), SHORT_WAIT);
  const id = await startAndOpen('Publish when I am away', { command: 'npm publish' });
  expect(await saidBy(invoke, id)).toContain('There is no answer yet');
  await expect(card()).toContainText('The agent has ended its turn and uses no running slot. If you allow this, oIDE tells it to carry on.');
  await expect(line('Vault npm publish token, no answer yet')).toBeVisible();
  await shot('13-the-turn-ended');
  await press(card(), /^Allow once/);
  await expect(card()).toBeHidden();
  await expect(page.getByRole('main').getByText(`oIDE told the agent that it can use ${TOKEN} now`)).toBeVisible();
  await ctx.app.evaluate(() => void (0, eval)('globalThis.setTimeout = globalThis.usualTimeout'));
});

test('a command that oIDE runs says how it gets the secret, and how it ended', async () => {
  const id = await startAndOpen('Publish the next one', { program: 'true', secretIn: { way: 'env', variable: 'NODE_AUTH_TOKEN' } });
  // `true` is not one of the entry's commands: it can only be allowed once.
  await expect(card()).toContainText('In the variable NODE_AUTH_TOKEN');
  await expect(card().getByRole('button', { name: 'Always…' })).toHaveCount(0);
  await press(card(), /^Allow once/);
  expect(await saidBy(invoke, id)).toContain('It ended with exit code 0.');
  await expect(line('Vault npm publish token, allowed, exit 0')).toBeVisible();
});

// Last: from here on the entry asks nobody in this project.
test('Always asks for the passphrase, and then nobody is asked again', async () => {
  const next = await startAndOpen('Publish version 1.15.0', { command: 'npm publish --access public' });
  await press(card(), 'Always…');
  const always = dialog(`Always allow ${TOKEN}?`);
  await expect(always.getByLabel('Passphrase')).toBeFocused();
  await always.getByRole('radio', { name: /All agents in/ }).click();
  await expect(always.getByRole('checkbox')).not.toBeChecked();
  await expect(always).toContainText('Only for npm publish. Anything else asks again.');
  await shot('14-always');
  await always.getByLabel('Passphrase').fill('not the passphrase');
  await always.getByRole('button', { name: 'Always allow' }).click();
  await expect(always).toContainText('That is not the passphrase. Try again.');
  await always.getByLabel('Passphrase').fill(PASSPHRASE);
  await always.getByRole('button', { name: 'Always allow' }).click();
  expect(await saidBy(invoke, next)).toContain('until the user takes it back');

  const quiet = await askAs(invoke, projectId, 'Asks nobody', { command: 'npm publish' });
  expect(await saidBy(invoke, quiet)).toContain('You can use');
});
