import { rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { invoker } from './autopilot-setup';
import { phoneShot } from './phone';
import { PASSPHRASE } from './vault-ask';
import { makeRepo } from './vault-setup';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The secrets of MCP servers go into the Vault, on the built web server (wiki vault.md › Where an MCP server's tokens are):
 * the person takes the offer, the vault locks, an agent with such a server waits, and Add custom says to unlock first.
 */

const SEARCH = { id: 'search', name: 'search', route: 'command', transport: { kind: 'stdio', command: 'node', args: ['search.js'], envKeys: ['KEY'] }, tools: [], projects: [], allProjects: true, savedTo: 'my-settings', reviewed: false };
const AREA = 'vault-mcp-tokens';

let ctx: LaunchedWebApp;
let dir: string;
let projectId: string;
/** A remote MCP server that wants a sign-in. */
let remote: Server;

test.describe.configure({ mode: 'serial', timeout: 90_000 });
const invoke = (command: string, input?: unknown) => invoker(ctx.page)(command, input);
const rail = (name: string) => ctx.page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name, exact: true }).click();

test.beforeAll(async () => {
  remote = createServer((_req, res) => void res.writeHead(401).end());
  await new Promise<void>((done) => remote.listen(0, '127.0.0.1', done));
  const made = makeRepo();
  dir = made.dir;
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: made.repo, OIDE_WEB_START_PATH: made.repo });
  const { page } = ctx;
  await page.setViewportSize({ width: 1280, height: 800 });
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).click();
  await page.getByRole('button', { name: 'Trust project' }).click();
  projectId = ((await opened) as { id: string }).id;
  const saved = invoke('custom.save', { server: SEARCH, secrets: { KEY: 'made-up-variable' } });
  await page.getByRole('dialog').getByRole('button').last().click();
  expect(await saved).toMatchObject({ id: 'search' });
  await invoke('vault.create', { passphrase: PASSPHRASE });
  await page.reload();
});
test.afterAll(async () => {
  await ctx?.close();
  remote?.closeAllConnections();
  remote?.close();
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

test('the offer names the servers, asks who is there and moves what they need', async () => {
  const { page } = ctx;
  await rail('Vault');
  const offer = page.getByRole('form', { name: 'Move your MCP token here' });
  await expect(offer).toContainText('search');
  await expect(offer).toContainText('agents that use this MCP server wait until you unlock the vault');
  await phoneShot(page, AREA, '1-offer');
  await offer.getByRole('button', { name: 'Move it here' }).click();
  await page.getByRole('dialog', { name: 'Confirm that it is you' }).getByLabel('Passphrase').fill(PASSPHRASE);
  await page.keyboard.press('Enter');
  const kept = page.getByRole('region', { name: 'Used by oIDE' });
  await expect(kept.getByText(/^MCP token · used by oIDE/)).toBeVisible();
  await expect(offer).toBeHidden();
  await phoneShot(page, AREA, '2-moved');
});

test('locked: the agent waits and says why, Add custom says to unlock first, and the unlock over that dialog starts the agent', async () => {
  const { page } = ctx;
  await page.getByRole('button', { name: 'Lock now' }).click();
  const [agent] = (await invoke('agents.spawn', { projectId, title: 'Uses the server', goal: 'Say hello', mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } } })) as Array<{ id: string }>;
  await expect(page.getByText('Waiting for the vault · 1')).toBeVisible();
  await expect(page.getByText('The token of an MCP server it uses is in the vault. It starts once you unlock it.')).toBeVisible();
  await phoneShot(page, AREA, '3-waiting');

  await rail('Extension marketplace');
  await page.getByRole('button', { name: 'Add custom' }).first().click();
  const add = page.getByRole('dialog', { name: 'Add a custom tool' });
  await add.getByLabel('MCP server URL').fill(`http://127.0.0.1:${(remote.address() as AddressInfo).port}/mcp`);
  await add.getByRole('button', { name: 'Connect' }).click();
  await add.getByRole('button', { name: 'Use a token instead' }).click();
  await expect(add.getByRole('note')).toContainText('Unlock it to sign in or save a token.');
  await expect(add.getByLabel('Token', { exact: true })).toBeDisabled();
  await phoneShot(page, AREA, '4-add-custom-locked');

  // Its dialog is above this one and takes the keyboard.
  await add.getByRole('button', { name: 'Unlock the vault' }).click();
  await expect(page.getByRole('dialog', { name: 'Unlock the vault' }).getByLabel('Passphrase')).toBeFocused();
  // The unlock also says that this tab is the person's, with a command of its own that ends after the dialog closed.
  const confirmed = page.waitForResponse((r) => r.url().endsWith('/_oide/invoke') && (r.request().postData() ?? '').includes('vault.confirmTab'));
  await page.keyboard.type(PASSPHRASE);
  await page.keyboard.press('Enter');
  await expect(add.getByLabel('Token', { exact: true })).toBeEnabled();
  await expect(add.getByRole('note')).toBeHidden();
  await expect.poll(async () => ((await invoke('agents.list')) as Array<{ id: string; status: string }>).find((a) => a.id === agent!.id)?.status, { timeout: 30_000 }).not.toBe('queued');

  await add.getByLabel('Token', { exact: true }).fill('made-up-token');
  // So nothing asks for the passphrase again: the tool is added at once.
  await (await confirmed).finished();
  await add.getByRole('button', { name: 'Add tool' }).click();
  await expect(add).toBeHidden();
  expect(((await invoke('custom.tokens')) as { place: string; inVault: string[] }).inVault).toHaveLength(2);
});
