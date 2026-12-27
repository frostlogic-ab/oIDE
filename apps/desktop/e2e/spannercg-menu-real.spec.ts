import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { launchApp, openTiles, type LaunchedApp } from './app';

/**
 * The manual check of spannercg's project menu (wiki extensions.md), with an installed spannercg: it runs only when the variable
 * names it, never in CI.
 *
 *   OIDE_E2E_REAL_SPANNERCG=<full path of spannercg, or spannercg.cmd> \
 *     pnpm --filter @oide/desktop exec playwright test e2e/spannercg-menu-real.spec.ts
 *
 * The menu has to follow one setup without a restart: none, busy, ready; then a rebuild, and after a removal none again. spannercg's
 * connection is an empty one of the test, and a stand-in `docker` that is never running comes first on PATH: every dialog here is answered
 * with yes, and Set up spannercg would otherwise accept Spanner Omni's licence for the person and start it in their Docker. No agent runs.
 */

const SPANNERCG = process.env.OIDE_E2E_REAL_SPANNERCG;
/** Where to put screenshots, if anywhere. */
const SHOTS = process.env.OIDE_E2E_SHOTS;

let ctx: LaunchedApp | undefined;
let root: string | undefined;

test.afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
  if (root) await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }).catch(() => undefined);
});

test("the project menu follows spannercg's setup, rebuild and removal", async () => {
  test.skip(!SPANNERCG, 'Set OIDE_E2E_REAL_SPANNERCG to run this manual check.');
  test.setTimeout(120_000);
  root = mkdtempSync(join(tmpdir(), 'oide-e2e-spannercg-menu-'));
  const repo = join(root, 'shop');
  const config = join(root, 'config');
  const bin = join(root, 'bin');
  for (const d of [join(repo, 'src'), config, bin]) mkdirSync(d, { recursive: true });
  writeFileSync(join(repo, 'src', 'ledger.ts'), 'export function total(): number {\n  return 1;\n}\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  // The person's own spannercg, with a pause before `index`: a small project is done before anyone can open the menu.
  const wrapper = join(bin, 'wrapper.mjs');
  writeFileSync(
    wrapper,
    `import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
if (args[0] === 'index') await new Promise((r) => setTimeout(r, 5000));
const real = ${JSON.stringify(SPANNERCG)};
const r = process.platform === 'win32' ? spawnSync('"' + real + '" ' + args.join(' '), { shell: true, stdio: 'inherit' }) : spawnSync(real, args, { stdio: 'inherit' });
process.exit(r.status ?? 1);
`,
  );
  writeFileSync(join(bin, 'spannercg.cmd'), `@"${process.execPath}" "${wrapper}" %*\r\n`);
  writeFileSync(join(bin, 'spannercg'), `#!/bin/sh\nexec "${process.execPath}" "${wrapper}" "$@"\n`);
  writeFileSync(join(bin, 'docker.cmd'), '@echo Cannot connect to the Docker daemon 1>&2\r\n@exit /b 1\r\n');
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\necho Cannot connect to the Docker daemon >&2\nexit 1\n');
  for (const name of ['spannercg', 'docker']) chmodSync(join(bin, name), 0o755);

  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH')!;
  ctx = await launchApp({
    OIDE_E2E_TRUST: 'trust',
    OIDE_E2E_CONFIRM: 'accept',
    OIDE_E2E_OPEN_PATHS: repo,
    APPDATA: config,
    XDG_CONFIG_HOME: config,
    [pathKey]: `${bin}${delimiter}${process.env[pathKey]}`,
  });
  const { page } = ctx;
  type Invoke = (command: string, input?: unknown) => Promise<unknown>;
  const invoke: Invoke = (command, input) => page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);
  const project = (await invoke('projects.open', { path: repo })) as { id: string };

  await openTiles(page);
  const menu = page.getByRole('menu');
  const openMenu = async () => {
    await page.getByRole('complementary', { name: 'Projects' }).getByRole('button', { name: /^shop/ }).click({ button: 'right' });
    await expect(menu).toBeVisible();
  };
  /** The extension's items; the menu stays open for a picture. */
  const items = async (shot: string) => {
    await openMenu();
    const labels = (await menu.getByRole('menuitem').allTextContents()).filter((l) => l.includes('spannercg'));
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${shot}.png`) });
    await page.keyboard.press('Escape');
    return labels;
  };
  const choose = async (name: string) => {
    await openMenu();
    await menu.getByRole('menuitem', { name }).click();
  };
  const READY = ['Sync spannercg now', 'Rebuild spannercg index…', 'spannercg status', 'Remove spannercg index…'];
  const BUSY = ['Cancel spannercg job', 'spannercg status'];
  const becomes = (shot: string, list: string[]) => expect.poll(() => items(shot), { timeout: 40_000, intervals: [300] }).toEqual(list);

  await invoke('extensions.setEnabled', { id: '@oide/ext-spannercg', projectId: project.id, enabled: true });
  await becomes('1-busy', BUSY);
  await becomes('2-ready', READY);
  expect(existsSync(join(repo, '.spannercg'))).toBe(true);

  await choose('Rebuild spannercg index…');
  await becomes('3-rebuilding', BUSY);
  await becomes('4-rebuilt', READY);

  await choose('Remove spannercg index…');
  await becomes('5-removed', ['Set up spannercg']);
  expect(existsSync(join(repo, '.spannercg'))).toBe(false);

  await choose('Set up spannercg');
  await becomes('6-busy-again', BUSY);
  await choose('Cancel spannercg job');
  await becomes('7-cancelled', ['Set up spannercg', 'spannercg status']);
  await choose('Set up spannercg');
  await becomes('8-ready', READY);

  await choose('spannercg status');
  const section = page.getByRole('region', { name: 'spannercg settings' });
  await expect(section).toBeFocused();
  await expect(section.getByText(/1 files?, \d+ symbols\./)).toBeVisible();
  await expect(section.getByText('Database: none; the index is on this computer only.')).toBeVisible();
  if (SHOTS) await page.screenshot({ path: join(SHOTS, '9-status.png') });
});
