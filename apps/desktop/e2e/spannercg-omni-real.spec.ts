import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { launchApp, type LaunchedApp } from './app';

/**
 * The manual check of "set up and start a local Spanner Omni" (wiki extensions.md, ADR 0065), with the person's OWN
 * Docker and an installed spannercg on PATH. It runs only when asked, never in CI: it downloads Spanner Omni when the
 * image is not there, so whoever runs it accepts the Spanner Omni License Terms (no production or commercial use).
 *
 *   OIDE_E2E_REAL_OMNI=accept pnpm --filter @oide/desktop exec playwright test e2e/spannercg-omni-real.spec.ts
 *
 * From "off" to "Local Spanner Omni is running", a restart of oIDE, and Remove, all through oIDE's window. spannercg's
 * config goes to a folder of the test, and every container that was there before has to be there afterwards.
 */

const NAME = 'oide-spanner-omni';
/** Where to put screenshots, if anywhere. */
const SHOTS = process.env.OIDE_E2E_SHOTS;

type Invoke = (command: string, input?: unknown) => Promise<unknown>;
const invoker = (page: Page): Invoke => (command, input) =>
  page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
const state = () => docker('container', 'inspect', '--format', '{{.State.Status}} {{.State.ExitCode}}', NAME);
/** Everything in Docker that is not oIDE's. */
const others = () => docker('ps', '-a', '--no-trunc', '--format', '{{.ID}} {{.Names}} {{.State}}').split('\n').filter((l) => !l.includes(` ${NAME} `)).sort();
const personsConfig = () => {
  const file = process.platform === 'win32' ? join(process.env.APPDATA!, 'spannercg', 'config.json') : join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'spannercg', 'config.json');
  return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : 'none';
};

test('from off to a running local Spanner Omni, only with oIDE\'s window', async () => {
  test.skip(process.env.OIDE_E2E_REAL_OMNI !== 'accept', 'set OIDE_E2E_REAL_OMNI=accept (needs Docker and spannercg)');
  test.setTimeout(15 * 60_000);

  const root = mkdtempSync(join(tmpdir(), 'oide-e2e-omni-'));
  const config = join(root, 'config');
  const repo = join(root, 'payments');
  mkdirSync(config);
  mkdirSync(repo);
  writeFileSync(join(repo, 'charge.ts'), 'export const charge = 1;\n');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const env = { OIDE_E2E_OPEN_PATHS: repo, OIDE_E2E_CONFIRM: 'accept', OIDE_E2E_TRUST: 'trust', APPDATA: config, XDG_CONFIG_HOME: config, OIDE_USER_DATA: join(root, 'user-data') };
  const before = { others: others(), config: personsConfig() };
  let l: LaunchedApp | undefined;

  const shot = async (page: Page, name: string) => {
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`) });
  };
  const openSettings = async (page: Page) => {
    await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Extensions' }).click();
  };

  try {
    l = await launchApp(env);
    await invoker(l.page)('projects.open', { path: repo });
    // Marketplace: turn the extension on for the project, as a person does.
    await l.page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Marketplace' }).click();
    await l.page.getByRole('button', { name: /spannercg/i }).first().click();
    const on = l.page.getByRole('checkbox', { name: 'payments' });
    // Ticked only once main has turned it on, which check() does not wait for.
    await on.click();
    await expect(on).toBeChecked();
    await openSettings(l.page);
    await expect(l.page.getByText('spannercg is ready; no database is connected')).toBeVisible({ timeout: 60_000 });
    await shot(l.page, 'omni-1-offer');

    await l.page.getByRole('button', { name: 'Use local Spanner Omni' }).click();
    await expect(l.page.getByText('Starting local Spanner Omni…')).toBeVisible({ timeout: 10 * 60_000 });
    await shot(l.page, 'omni-2-starting');
    await expect(l.page.getByText('Local Spanner Omni is running')).toBeVisible({ timeout: 5 * 60_000 });
    await shot(l.page, 'omni-3-running');
    expect(state()).toBe('running 0');
    expect(docker('port', NAME)).toMatch(/^15000\/tcp -> 127\.0\.0\.1:\d+$/);
    expect(JSON.parse(readFileSync(join(config, 'spannercg', 'config.json'), 'utf8'))).toMatchObject({ backend: 'omni' });

    // Quit: oIDE does not wait, Docker stops it cleanly on its own.
    await l.app.close();
    await expect.poll(state, { timeout: 150_000, intervals: [1000] }).toBe('exited 0');

    l = await launchApp(env);
    await openSettings(l.page);
    await expect(l.page.getByText('Local Spanner Omni is running')).toBeVisible({ timeout: 5 * 60_000 });

    // It crashes: oIDE starts it again.
    docker('kill', NAME);
    await expect(l.page.getByText(/stopped by itself; starting it again \(1 of 3\)/)).toBeVisible({ timeout: 30_000 });
    await shot(l.page, 'omni-4-crashed');
    await expect(l.page.getByText('Local Spanner Omni is running')).toBeVisible({ timeout: 5 * 60_000 });

    // The person stops it, with Docker's default 10 seconds: it stays stopped until they start it again.
    docker('stop', NAME);
    await expect(l.page.getByText('Local Spanner Omni was stopped')).toBeVisible({ timeout: 30_000 });
    console.log(`after docker stop: ${state()}`);
    await shot(l.page, 'omni-5-stopped');
    await l.page.getByRole('button', { name: 'Start again' }).click();
    await expect(l.page.getByText('Local Spanner Omni is running')).toBeVisible({ timeout: 5 * 60_000 });

    await l.page.getByRole('button', { name: 'Remove local Spanner Omni' }).click();
    await expect(l.page.getByText('spannercg is ready; no database is connected')).toBeVisible({ timeout: 60_000 });
    for (const kind of ['container', 'volume', 'network']) expect(docker(kind, 'ls', ...(kind === 'container' ? ['-a'] : []), '--filter', `name=${NAME}`, '-q')).toBe('');
    expect(existsSync(join(config, 'spannercg', 'config.json'))).toBe(false);
    expect({ others: others(), config: personsConfig() }).toEqual(before);
  } finally {
    await l?.app.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
});
