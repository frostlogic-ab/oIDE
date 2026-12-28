import { rm } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { invoker } from './autopilot-setup';
import { phoneShot } from './phone';
import { PASSPHRASE } from './vault-ask';
import { makeRepo } from './vault-setup';
import { launchWebApp, type LaunchedWebApp } from './web-app';

/**
 * The key of a custom model goes into the Vault, on the built web server (wiki vault.md › System entries): the person
 * takes the offer and shows who they are, the vault locks, an agent on that model waits, and the unlock starts it.
 */

const MODEL = { id: 'gateway', name: 'Work gateway', provider: 'compatible-api', baseUrl: 'https://llm.example.invalid', model: 'coder', hasKey: false, extraEnv: {} };
const AREA = 'vault-model-keys';

let ctx: LaunchedWebApp;
let dir: string;
let projectId: string;

test.describe.configure({ mode: 'serial', timeout: 90_000 });
const invoke = (command: string, input?: unknown) => invoker(ctx.page)(command, input);
const rail = (name: string) => ctx.page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name, exact: true }).click();

test.beforeAll(async () => {
  const made = makeRepo();
  dir = made.dir;
  ctx = await launchWebApp({ OIDE_WEB_BROWSE_ROOT: made.repo, OIDE_WEB_START_PATH: made.repo });
  const { page } = ctx;
  const opened = invoke('projects.open', {});
  await page.getByRole('button', { name: 'Select this folder' }).click();
  await page.getByRole('button', { name: 'Trust project' }).click();
  projectId = ((await opened) as { id: string }).id;
  const saved = invoke('settings.saveCustomModel', { model: MODEL, apiKey: 'made-up-key' });
  await page.getByRole('dialog').getByRole('button').last().click();
  expect(await saved).toMatchObject({ hasKey: true });
  await invoke('vault.create', { passphrase: PASSPHRASE });
  await page.reload();
});
test.afterAll(async () => {
  await ctx?.close();
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

test('the offer says what it means, asks who is there and moves the key', async () => {
  const { page } = ctx;
  await rail('Vault');
  const offer = page.getByRole('form', { name: 'Move your model key here' });
  await expect(offer).toContainText('Work gateway');
  await expect(offer).toContainText('agents on this model wait until you unlock the vault');
  await page.setViewportSize({ width: 1280, height: 800 });
  await phoneShot(page, AREA, '1-offer');
  await offer.getByRole('button', { name: 'Move the key' }).click();
  await page.getByRole('dialog', { name: 'Confirm that it is you' }).getByLabel('Passphrase').fill(PASSPHRASE);
  await page.keyboard.press('Enter');
  const kept = page.getByRole('region', { name: 'Used by oIDE' });
  await expect(kept.getByText(/^Model key · used by oIDE/)).toBeVisible();
  await expect(offer).toBeHidden();
  await kept.getByRole('button', { name: 'Log of Work gateway' }).click();
  await expect(kept).toContainText('A key that oIDE uses was saved');
  await phoneShot(page, AREA, '2-moved');
});

test('locked: the agent on that model waits and says why, Settings says to unlock first, and the unlock starts it', async () => {
  const { page } = ctx;
  await page.getByRole('button', { name: 'Lock now' }).click();
  const [agent] = (await invoke('agents.spawn', { projectId, title: 'On the gateway', goal: 'Say hello', mode: 'acceptEdits', strategy: { kind: 'single', lead: { model: 'sonnet' } }, customModel: { id: MODEL.id } })) as Array<{ id: string }>;
  await expect(page.getByText('Waiting for the vault · 1')).toBeVisible();
  await expect(page.getByText('The key of its model is in the vault. It starts once you unlock it.')).toBeVisible();
  await phoneShot(page, AREA, '3-waiting');

  await rail('Settings');
  await page.getByRole('tab', { name: 'Models' }).click();
  await expect(page.getByText('Key stored in the locked vault')).toBeVisible();
  await page.getByRole('button', { name: `Edit ${MODEL.name}` }).click();
  await expect(page.getByLabel('API key or token')).toBeDisabled();
  await page.getByRole('button', { name: 'Unlock the vault' }).scrollIntoViewIfNeeded();
  await phoneShot(page, AREA, '4-form-locked');

  await page.getByRole('button', { name: 'Unlock the vault' }).click();
  await page.getByRole('dialog', { name: 'Unlock the vault' }).getByLabel('Passphrase').fill(PASSPHRASE);
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('API key or token')).toBeEnabled();
  await expect.poll(async () => ((await invoke('agents.list', {})) as Array<{ id: string; status: string }>).find((a) => a.id === agent!.id)?.status, { timeout: 30_000 }).not.toBe('queued');
});
