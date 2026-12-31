import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { NO_SSHD, startSshd, type Sshd } from '../src/main/services/vault/ssh/openssh.fixtures';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';
import { artifactAgent, KEY, knownServer, makeEntries, PASSPHRASE, press, saidBy, SHORT_WAIT, toolCall } from './vault-ask';
import { invoker, makeRepo, startService } from './vault-setup';

/**
 * The Vault in a research and in a planning agent (wiki vault.md › Asking), as a person meets it: started through their
 * dialogs, answered in the Agent panel of the record or the board, found from every place that says an agent waits, and
 * read back in the log. The desktop app with the fake CLI. On a phone: phone-vault.spec.ts.
 */

const OUT = resolve(import.meta.dirname, '../test-results/vault-artifact-agents');
const BOARD = 'Roadmap';
const HOST = 'staging.example.com';
/** The key and the token of the servers that this test starts. */
const PLAN_KEY = 'planning server key';
const REGISTRY = 'package registry token';

const RESEARCH = { title: 'Research: Is staging on the newest release?', reason: 'I compare the version on the server.' };
const LATE = { title: 'Research: Which jobs run on staging at night?', reason: 'I read the timers on the server.' };
const AWAY = { title: 'Research: Which versions of the package are out?', reason: 'The registry lists them only with a token.' };
const PLAN = { title: 'Plan: Upgrade the staging server', reason: 'I look at what runs there before I plan.' };
const LATE_PLAN = { title: 'Plan: Back up the staging server', reason: 'I look at the disks before I plan.' };

let ctx: LaunchedApp;
let page: Page;
let userData: string;
let dir: string;
let service: Awaited<ReturnType<typeof startService>>;
/** A server the planning agent really logs in to. Where there is no `sshd`, its `ssh` finds no server, and only the end differs. */
let sshd: Sshd | undefined;
const planHost = () => sshd?.host ?? HOST;

test.describe.configure({ mode: 'serial', timeout: 90_000 });

const invoke = (command: string, input?: unknown) => invoker(page)(command, input);
const main = () => page.getByRole('main');
const dialog = (name: string) => page.getByRole('dialog', { name, exact: true });
const nav = (name: string | RegExp) => page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name });
/** The Agent panel of the open record or board, and the request in it. */
const panel = (artifact: string) => page.getByRole('region', { name: `${artifact} (open)` }).getByRole('complementary', { name: 'Agent' });
const card = (artifact: string) => panel(artifact).getByRole('group', { name: 'Vault request' });
const clearToasts = async () => {
  for (const close of await page.getByRole('button', { name: /^Dismiss: / }).all()) await close.click({ timeout: 1000 }).catch(() => undefined);
};
const shot = async (name: string) => {
  mkdirSync(OUT, { recursive: true });
  await clearToasts();
  await page.screenshot({ path: join(OUT, `${name}-1280x800.png`) });
};

async function passphrase(): Promise<void> {
  await dialog('Unlock the vault').getByLabel('Passphrase', { exact: true }).fill(PASSPHRASE);
  await page.keyboard.press('Enter');
}

/** The library: a second press on Artifacts leaves the view that is open. */
async function openLibrary(): Promise<void> {
  const research = page.getByRole('button', { name: 'Research…', exact: true });
  await nav(/^Agents/).click();
  await nav('Artifacts').click();
  const back = page.getByRole('region', { name: /\(open\)$/ }).getByRole('button', { name: 'Artifacts', exact: true });
  await expect(research.or(back).first()).toBeVisible();
  if (await back.first().isVisible()) await back.first().click();
  await expect(page.getByRole('tabpanel', { name: 'Artifacts' })).toBeVisible();
}

/** Artifacts › Research… › the question › Start research. Resolves to the agent's id. */
async function research({ title }: { title: string }, call: string): Promise<string> {
  await openLibrary();
  await page.getByRole('button', { name: 'Research…', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Research with an agent' });
  await form.getByRole('combobox', { name: 'Project' }).selectOption({ label: 'oide' });
  await form.getByLabel('Question').fill(`${title.replace('Research: ', '')}\n${call}`);
  await form.getByRole('button', { name: 'Start research' }).click();
  await expect(panel(title)).toBeVisible({ timeout: 20_000 });
  return artifactAgent(invoke, title);
}

/** Artifacts › the board › Plan with an agent… › Start planning, and then yes to the command, which Manual asks about first. */
async function plan({ title, reason }: { title: string; reason: string }): Promise<string> {
  await openLibrary();
  await page.getByRole('tabpanel', { name: 'Artifacts' }).getByRole('button', { name: new RegExp(BOARD) }).first().dblclick();
  await page.getByRole('region', { name: `${BOARD} (open)` }).getByRole('button', { name: 'Plan with an agent…' }).first().click();
  const form = dialog('Plan with an agent');
  await form.getByLabel('Goal').fill(`${title.replace('Plan: ', '')}\n${toolCall('vault_ssh', { entry: PLAN_KEY, host: planHost(), user: userInfo().username, command: 'uptime', reason })}`);
  await form.getByRole('button', { name: 'Start planning' }).click();
  await expect(form).toBeHidden({ timeout: 20_000 });
  const allow = panel(BOARD).getByRole('button', { name: /^Allow once/ });
  await expect(panel(BOARD)).toContainText('uptime', { timeout: 30_000 });
  await expect(card(BOARD)).toHaveCount(0);
  await allow.click();
  return artifactAgent(invoke, title);
}

/** What the planning agent hears once its `ssh` has run. */
const RAN = () => (sshd ? /up 3 days/ : /ssh|exit code/i);

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'oide-e2e-vault-artifact-'));
  const made = makeRepo();
  dir = made.dir;
  service = await startService();
  const authorized = join(dir, 'authorized');
  if (!NO_SSHD) sshd = await startSshd(dir, 'planned', authorized, ['ForceCommand echo up 3 days']);
  ctx = await launchApp({ OIDE_CLAUDE_PATH: FAKE_CLAUDE, OIDE_E2E_TRUST: 'trust', OIDE_E2E_CONFIRM: 'accept', OIDE_E2E_OPEN_PATHS: made.repo, ...knownServer(dir) }, { userData });
  page = ctx.page;
  await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setContentSize(1280, 800));
  const { id: projectId } = (await invoke('projects.open', { path: made.repo })) as { id: string };
  await invoke('artifacts.create', { title: BOARD, kind: 'board', projectId, location: 'app-data' });
  await makeEntries(invoke);
  await invoke('vault.addEntry', { name: REGISTRY, note: 'Reads the list of versions', hosts: [service.host], commands: [], value: { kind: 'token', token: 'MARKER-registry' } });
  const { publicKey } = (await invoke('vault.makeSshKey', { name: PLAN_KEY, hosts: [planHost()] })) as { publicKey: string };
  writeFileSync(authorized, `${publicKey}\n`, { mode: 0o600 });
});
test.afterAll(async () => {
  await ctx?.close();
  sshd?.child.kill();
  service?.close();
  for (const path of [userData, dir]) if (path) await rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

test('a research agent asks for the SSH key in its conversation, and hears that it may use it', async () => {
  const id = await research(RESEARCH, toolCall('vault_ask', { entry: KEY, host: HOST, reason: RESEARCH.reason }));
  const ask = card(RESEARCH.title);
  await expect(ask).toContainText(`Wants to use ${KEY}`, { timeout: 30_000 });
  await expect(ask).toContainText(HOST);
  await expect(ask).toContainText(RESEARCH.reason);
  await expect(ask).toContainText('oIDE signs the connection. The agent does not see the key.');
  await expect(ask.getByRole('button', { name: 'This session' })).not.toHaveAttribute('aria-disabled');
  await shot('1-research-asks');
  await press(ask, 'This session');
  expect(await saidBy(invoke, id)).toContain('for the rest of this session');
  await expect(ask).toBeHidden();
  await expect(panel(RESEARCH.title).getByRole('button', { name: `Vault ${KEY}, allowed for this session` })).toBeVisible();
  await shot('2-research-allowed');
});

test('a research agent that asked while the vault was locked: unlocked from the status bar, a message leads to its request', async () => {
  await invoke('vault.lock');
  const id = await research(LATE, toolCall('vault_ask', { entry: KEY, host: HOST, reason: LATE.reason }));
  await expect(card(LATE.title)).toContainText('The vault is locked', { timeout: 30_000 });
  await shot('3-research-locked');
  await nav(/^Agents/).click();
  await page.getByRole('contentinfo').getByRole('button', { name: 'Vault locked · 1 waiting' }).click();
  await passphrase();

  const toast = page.getByTestId('toasts').getByRole('status').filter({ hasText: `${LATE.title} waits for the Vault` });
  await toast.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(card(LATE.title)).toContainText(LATE.reason);
  await press(card(LATE.title), /^Allow once/);
  expect(await saidBy(invoke, id)).toContain(`You can use ${KEY}`);
});

test('Needs you on Artifacts, and the Vault, lead to the request after the agent ended its turn too', async () => {
  await ctx.app.evaluate((_electron, code) => void (0, eval)(`globalThis.usualTimeout = globalThis.setTimeout; ${code}`), SHORT_WAIT);
  const id = await research(AWAY, toolCall('vault_fetch', { entry: REGISTRY, url: `http://${service.host}/versions`, reason: AWAY.reason }));
  expect(await saidBy(invoke, id)).toContain('There is no answer yet');
  await nav(/^Agents/).click();
  // The agent is not on the Wall: the mark on Artifacts is its Needs you.
  await expect(nav('Artifacts: an artifact agent needs you')).toBeVisible();
  await shot('4-needs-you');
  await nav('Artifacts: an artifact agent needs you').click();
  await expect(card(AWAY.title)).toContainText('The agent has ended its turn');

  await nav(/^Vault/).click();
  await main().getByRole('region', { name: 'Waiting for you · 1' }).getByRole('button', { name: `Answer ${AWAY.title}` }).click();
  await expect(card(AWAY.title)).toBeVisible();
  await shot('5-the-turn-ended');
  await press(card(AWAY.title), 'This session');
  await expect(card(AWAY.title)).toBeHidden();
  await expect(panel(AWAY.title).getByText(`oIDE told the agent that it can use ${REGISTRY} now`)).toBeVisible();
  await expect(nav('Artifacts')).toBeVisible();
  await ctx.app.evaluate(() => void (0, eval)('globalThis.setTimeout = globalThis.usualTimeout'));

  // Now the agent makes its call again.
  await panel(AWAY.title).getByLabel('Message this agent', { exact: true }).fill(toolCall('vault_fetch', { entry: REGISTRY, url: `http://${service.host}/versions`, reason: AWAY.reason }));
  await panel(AWAY.title).getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => ((await invoke('agents.list')) as Array<{ id: string; lastMessage?: string }>).find((a) => a.id === id)?.lastMessage, { timeout: 30_000 }).toContain('published');
});

test('a planning agent asks through vault_ssh on its board, and gets what the server answered', async () => {
  const id = await plan(PLAN);
  const ask = card(BOARD);
  await expect(ask).toContainText(`Wants to use ${PLAN_KEY}`, { timeout: 30_000 });
  await expect(ask).toContainText(planHost());
  await expect(ask).toContainText(PLAN.reason);
  await expect(ask.getByRole('button', { name: /^Allow once/ })).not.toHaveAttribute('aria-disabled');
  await shot('6-planning-asks');
  await press(ask, /^Allow once/);
  expect(await saidBy(invoke, id)).toMatch(RAN());
  await expect(ask).toBeHidden();
  await shot('7-planning-ran');
});

test('a planning agent that asked while the vault was locked', async () => {
  await invoke('vault.lock');
  const id = await plan(LATE_PLAN);
  await expect(card(BOARD)).toContainText('The vault is locked', { timeout: 30_000 });
  await shot('8-planning-locked');
  await press(card(BOARD), 'Unlock');
  await passphrase();
  await expect(card(BOARD)).toContainText(LATE_PLAN.reason);
  await press(card(BOARD), /^Allow once/);
  expect(await saidBy(invoke, id)).toMatch(RAN());
});

test('the log has each request and use, with the right agent and project, and opens the agent on its artifact', async () => {
  await nav(/^Vault/).click();
  await page.getByRole('tablist', { name: 'Vault', exact: true }).getByRole('tab', { name: 'Log' }).click();
  await expect(main().getByText('Checked: no row was changed or is missing.')).toBeVisible();
  const row = (reason: string) => main().locator('[data-log-row]').filter({ hasText: reason }).first();
  for (const [{ title, reason }, entry, more] of [
    [RESEARCH, KEY, 'This session'],
    [LATE, KEY, 'Once'],
    [AWAY, REGISTRY, 'Answered 200'],
    [PLAN, PLAN_KEY, sshd ? 'Signed' : 'Once'],
    [LATE_PLAN, PLAN_KEY, sshd ? 'Signed' : 'Once'],
  ] as const) {
    await expect(row(reason), title).toContainText(title);
    await expect(row(reason), title).toContainText('oide');
    await expect(row(reason), title).toContainText(entry);
    await expect(main().locator('[data-log-row]').filter({ hasText: reason }).filter({ hasText: more }), title).not.toHaveCount(0);
  }
  await shot('9-the-log');
  await row(RESEARCH.reason).getByRole('button').click();
  await main().locator('[data-log-row][data-open]').getByRole('button', { name: 'Open agent' }).click();
  await expect(panel(RESEARCH.title)).toBeVisible();
  expect(ctx.consoleErrors).toEqual([]);
});
