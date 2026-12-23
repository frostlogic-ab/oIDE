import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { FAKE_CLAUDE, launchApp, type LaunchedApp } from './app';

/**
 * SpannerCG from "off" to an index that stays current, and away again, only through oIDE's window (docs/wiki/pages/extensions.md, ADR 0065).
 *
 * No network, no container and no Google account: `npm`, `docker` and `spannercg` are stand-ins that come first on PATH
 * (spannercg-stand-in.mjs). They say what the recordings in docs/wiki/raw/spannercg/ say, and log every call. OIDE_E2E_CONFIRM answers
 * oIDE's native questions with one answer for a whole launch, so accepting and declining are two tests.
 */

const WIN = process.platform === 'win32';
const STAND_IN = join(import.meta.dirname, 'spannercg-stand-in.mjs');
/** Where to put screenshots, if anywhere. */
const SHOTS = process.env.OIDE_E2E_SHOTS;

const CHARGE = "import { Ledger } from './ledger';\n\nexport function chargeCard(ledger: Ledger, amount: number): number {\n  return ledger.add(amount);\n}\n";
/** Four files and five symbols. */
const SOURCES = {
  'charge.ts': CHARGE,
  'ledger.ts': 'export class Ledger {\n  private sum = 0;\n  add(amount: number): number {\n    return (this.sum += amount);\n  }\n}\n',
  'refund.ts': 'export function refund(amount: number): number {\n  return -amount;\n}\n',
  'validate.ts': 'export const LIMIT = 100;\nexport function isValid(amount: number): boolean {\n  return amount <= LIMIT;\n}\n',
};

const READY = ['Sync spannercg now', 'Rebuild spannercg index…', 'spannercg status', 'Remove spannercg index…'];

interface Entry {
  pid: number;
  ppid?: number;
  call?: string;
  cwd?: string;
  repoId?: string;
  ended?: number;
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** A person's computer: a project `shop`, the stand-ins, and no spannercg yet. */
class Computer {
  // The long path: oIDE shows and passes that one, and the temp folder can be a link or a short name.
  readonly root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oide-e2e-spannercg-')));
  readonly repo = join(this.root, 'shop');
  private readonly bin = join(this.root, 'bin');
  private readonly config = join(this.root, 'config');

  constructor() {
    for (const d of [this.bin, this.config, join(this.root, 'world'), join(this.repo, 'src')]) mkdirSync(d, { recursive: true });
    for (const [name, text] of Object.entries(SOURCES)) writeFileSync(join(this.repo, 'src', name), text);
    this.git('init', '-q', '-b', 'main');
    this.git('config', 'user.name', 'oIDE E2E');
    this.git('config', 'user.email', 'e2e@oide.invalid');
    this.git('config', 'commit.gpgsign', 'false');
    this.git('add', '-A');
    this.git('commit', '-q', '-m', 'init');
    this.program('npm', `"${STAND_IN}" "${this.root}" npm`);
    this.program('docker', `"${STAND_IN}" "${this.root}" docker`);
    // The folder of the real one may be left out of PATH below.
    this.program('node', '');
  }

  private program(name: string, args: string): void {
    writeFileSync(join(this.bin, WIN ? `${name}.cmd` : name), WIN ? `@"${process.execPath}" ${args} %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" ${args} "$@"\n`, { mode: 0o755 });
  }

  git(...args: string[]): string {
    return execFileSync('git', args, { cwd: this.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  }

  /** The person has a spannercg of their own. */
  installSpannercg(): void {
    this.program('spannercg', `"${STAND_IN}" "${this.root}" spannercg`);
  }

  /** The person runs a Spanner Omni of their own, and connected their spannercg to it. */
  connectOwnOmni(endpoint: string): void {
    mkdirSync(join(this.config, 'spannercg'));
    writeFileSync(join(this.config, 'spannercg', 'config.json'), JSON.stringify({ backend: 'omni', endpoint, registryDatabase: 'codegraph-registry' }));
    writeFileSync(join(this.root, 'world', 'own-omni'), JSON.stringify(endpoint));
  }

  /** From now on this step waits, or nothing can be published; `off` ends that. */
  set(what: 'hold-npm' | 'hold-pull' | 'hold-index' | 'database-down'): void {
    writeFileSync(join(this.root, what), '');
  }

  off(what: Parameters<Computer['set']>[0]): void {
    rmSync(join(this.root, what));
  }

  launch(answer: 'accept' | 'deny'): Promise<LaunchedApp> {
    const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH')!;
    // Not a spannercg that is installed on this machine.
    const others = process.env[key]!.split(delimiter).filter((dir) => dir && !['spannercg', 'spannercg.cmd', 'spannercg.exe'].some((f) => existsSync(join(dir, f))));
    return launchApp({
      OIDE_CLAUDE_PATH: FAKE_CLAUDE,
      OIDE_E2E_TRUST: 'trust',
      OIDE_E2E_CONFIRM: answer,
      OIDE_E2E_OPEN_PATHS: this.repo,
      APPDATA: this.config,
      XDG_CONFIG_HOME: this.config,
      [key]: [this.bin, ...others].join(delimiter),
    });
  }

  private entries(): Entry[] {
    const file = join(this.root, 'calls.log');
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Entry) : [];
  }

  /** Every call of a stand-in so far, or those that start with `prefix`. */
  calls(prefix = ''): string[] {
    return this.entries().flatMap((e) => (e.call?.startsWith(prefix) ? [e.call] : []));
  }

  /** The project's graphs in the database, by id: the names in its code. */
  published(): Record<string, string[]> {
    const file = join(this.root, 'world', 'repos');
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, string[]>) : {};
  }

  /** The container, while there is one. */
  container(): { running: boolean; exit: number } | undefined {
    const file = join(this.root, 'world', 'container');
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as { running: boolean; exit: number }) : undefined;
  }

  /** The stand-ins that still run, with what started them. Those that ended by themselves said so: their process id may be another's now. */
  running(): string[] {
    const all = this.entries();
    const ended = new Set(all.flatMap((e) => (e.ended === undefined ? [] : [e.pid])));
    return all.flatMap((e) => (e.call && !ended.has(e.pid) && (isAlive(e.pid) || isAlive(e.ppid!)) ? [e.call] : []));
  }
}

let pc: Computer;
let ctx: LaunchedApp | undefined;

test.beforeEach(() => {
  pc = new Computer();
});

test.afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
  // A stand-in that still runs, after a test that failed, ends when this folder is gone.
  await rm(pc.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

/** oIDE quits: every program that it started ends, and the database is told to stop. */
async function quit(): Promise<void> {
  await ctx!.close();
  ctx = undefined;
  await expect.poll(() => pc.running(), { timeout: 20_000 }).toEqual([]);
}

type Invoke = (command: string, input?: unknown) => Promise<unknown>;

/** oIDE's window, as a person uses it. */
class Window {
  readonly settings;
  /** The status of spannercg itself, and of the project. */
  readonly overall;
  readonly project;

  constructor(readonly page: Page) {
    this.settings = page.getByRole('region', { name: 'spannercg settings' });
    const lines = this.settings.getByRole('list', { name: 'Status' }).getByRole('listitem');
    this.project = lines.filter({ has: page.getByText('shop:', { exact: true }) });
    this.overall = lines.filter({ hasNot: page.getByText('shop:', { exact: true }) });
  }

  /** Only for what a person does outside the window (the folder picker), and to read. */
  invoke: Invoke = (command, input) => this.page.evaluate(([c, i]) => (window as unknown as { oide: { invoke: Invoke } }).oide.invoke(c as string, i), [command, input] as const);

  async shot(name: string): Promise<void> {
    if (SHOTS) await this.page.screenshot({ path: join(SHOTS, `spannercg-${name}.png`) });
  }

  go(screen: string): Promise<void> {
    return this.page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: screen }).click();
  }

  /** Marketplace: tick the project under spannercg's "Enabled for". */
  async turnOn(): Promise<void> {
    await this.go('Marketplace');
    await this.page.getByRole('list', { name: 'Agent tools extensions' }).getByRole('button', { name: /^spannercg/ }).click();
    const box = this.page.getByRole('group', { name: 'Enabled for' }).getByRole('checkbox', { name: 'shop' });
    await expect(box).not.toBeChecked();
    await this.shot('1-marketplace');
    // The pane scrolls here, and its button keeps its height.
    const details = this.page.getByRole('complementary', { name: 'Extension details' });
    expect(await details.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    expect((await details.getByRole('button', { name: 'Built in' }).boundingBox())!.height).toBe(36);
    // Ticked only once main has turned it on, which check() does not wait for.
    await box.click();
    await expect(box).toBeChecked();
  }

  async openSettings(): Promise<void> {
    await this.go('Settings');
    await this.page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: 'Extensions' }).click();
  }

  /** Right-click the project in the Projects sidebar. */
  async openMenu() {
    await this.go('Agents');
    await this.page.getByRole('complementary', { name: 'Projects' }).getByRole('button', { name: /^shop/ }).click({ button: 'right' });
    const menu = this.page.getByRole('menu');
    await expect(menu).toBeVisible();
    return menu;
  }

  /** spannercg's items on that menu. */
  async items(shot?: string): Promise<string[]> {
    const menu = await this.openMenu();
    const items = (await menu.getByRole('menuitem').allTextContents()).filter((l) => l.includes('spannercg'));
    if (shot) await this.shot(shot);
    await this.page.keyboard.press('Escape');
    return items;
  }

  async choose(item: string): Promise<void> {
    await (await this.openMenu()).getByRole('menuitem', { name: item }).click();
  }
}

async function open(answer: 'accept' | 'deny'): Promise<Window> {
  ctx = await pc.launch(answer);
  const w = new Window(ctx.page);
  await w.invoke('projects.open', { path: pc.repo });
  return w;
}

test('accepted: from off to an index that follows the code, and removed again', async () => {
  test.setTimeout(240_000);
  for (const step of ['hold-npm', 'hold-index', 'hold-pull'] as const) pc.set(step);
  const w = await open('accept');
  expect(pc.calls()).toEqual([]);
  await w.turnOn();

  // The program.
  await w.openSettings();
  await expect(w.overall).toContainText('Installing spannercg 0.1.19…');
  await expect(w.overall).toContainText('npm downloads about 230 MB.');
  await w.shot('2-installing');
  pc.off('hold-npm');
  await expect(w.overall).toContainText('spannercg is ready; no database is connected', { timeout: 30_000 });
  await expect(w.overall).toContainText('spannercg 0.1.19 is installed');
  expect(pc.calls('npm')).toEqual([expect.stringMatching(/^npm ci --ignore-scripts --engine-strict /)]);

  // The index, by itself.
  await expect(w.project).toContainText('Indexing…');
  await expect(w.project.getByRole('button', { name: 'Cancel: shop' })).toBeVisible();
  await w.shot('3-indexing');
  // One short button stays beside the text.
  const cancel = (await w.project.getByRole('button', { name: 'Cancel: shop' }).boundingBox())!;
  const indexing = (await w.project.getByText('Indexing…').first().boundingBox())!;
  expect(cancel.x).toBeGreaterThanOrEqual(indexing.x + indexing.width);
  expect(cancel.y).toBeLessThan(indexing.y + indexing.height);
  pc.off('hold-index');
  await expect(w.project).toContainText(/Indexed .*\d/, { timeout: 30_000 });
  await expect(w.project).toContainText('4 files, 5 symbols.');
  await expect(w.project).toContainText('Database: none; the index is on this computer only.');
  expect(pc.git('status', '--porcelain', '--untracked-files=all')).toBe('');
  expect(pc.calls('docker')).toEqual([]);
  await w.shot('4-indexed');

  // The database, when the person asks for it.
  await w.overall.getByRole('button', { name: 'Use local Spanner Omni' }).click();
  await expect(w.overall).toContainText('Downloading Spanner Omni…');
  await expect(w.overall.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
  await w.shot('5-downloading');
  pc.off('hold-pull');
  await expect(w.overall).toContainText('Local Spanner Omni is running', { timeout: 30_000 });
  await expect(w.project).toContainText(/In the database as "shop-\w{10}"/, { timeout: 30_000 });
  await w.shot('6-running');
  // Three buttons do not squeeze the text, and stay inside the line.
  await expect(w.overall.getByRole('button')).toHaveText(['Connect to Cloud Spanner', 'Remove local Spanner Omni', 'Read the licence']);
  const line = (await w.overall.boundingBox())!;
  const text = (await w.overall.getByText('Local Spanner Omni is running', { exact: true }).boundingBox())!;
  expect(text.width).toBeGreaterThanOrEqual(line.width / 2);
  for (const button of await w.overall.getByRole('button').all()) {
    const box = (await button.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(line.x);
    expect(box.y).toBeGreaterThanOrEqual(line.y);
    expect(box.x + box.width).toBeLessThanOrEqual(line.x + line.width);
    expect(box.y + box.height).toBeLessThanOrEqual(line.y + line.height);
  }
  const [repoId, ...more] = Object.keys(pc.published());
  expect(more).toEqual([]);
  expect(pc.calls('docker create')).toEqual([expect.stringContaining('-p 127.0.0.1:')]);

  // An agent gets oIDE's own copy, with the project's index.
  const [agent] = (await w.invoke('agents.spawn', {
    projectId: ((await w.invoke('projects.list')) as { id: string }[])[0]!.id,
    title: 'Use the index',
    goal: 'Find what charges a card',
    mode: 'acceptEdits',
    strategy: { kind: 'single', lead: { model: 'sonnet' } },
  })) as { id: string }[];
  const mcp = join(ctx!.userData, 'agents', agent!.id, 'mcp.json');
  await expect.poll(() => existsSync(mcp)).toBe(true);
  const server = JSON.stringify((JSON.parse(readFileSync(mcp, 'utf8')) as { mcpServers: Record<string, unknown> }).mcpServers['spannercg']);
  expect(server).toContain(JSON.stringify(join('cli', '0.1.19', 'bin', WIN ? 'spannercg.cmd' : 'spannercg')).slice(1, -1));
  expect(server).toContain(JSON.stringify(pc.repo).slice(1, -1));
  await w.invoke('agents.stop', { agentId: agent!.id }).catch(() => undefined);

  // The code changes, and nobody asks for anything.
  await expect.poll(() => w.items('7-menu')).toEqual(READY);
  expect(pc.calls('spannercg sync')).toEqual([]);
  writeFileSync(join(pc.repo, 'src', 'charge.ts'), `${CHARGE.replace('chargeCard', 'settleCard')}export function tip(): number {\n  return 1;\n}\n`);
  await w.choose('spannercg status');
  await expect(w.settings).toBeFocused();
  await expect(w.project).toContainText(/Up to date, last sync .*\d/, { timeout: 90_000 });
  await expect(w.project).toContainText('4 files, 6 symbols.');
  expect(pc.published()[repoId!]).toEqual(expect.arrayContaining(['settleCard', 'tip']));
  expect(pc.published()[repoId!]).not.toContain('chargeCard');
  await w.shot('8-synced');

  // Away again: the project's index, and nothing else.
  await w.choose('Remove spannercg index…');
  await expect.poll(() => w.items('9-removed')).toEqual(['Set up spannercg']);
  await w.openSettings();
  await expect(w.project).toContainText('Not indexed: its index was removed');
  expect(existsSync(join(pc.repo, '.spannercg'))).toBe(false);
  expect(pc.published()).toEqual({});
  expect(readdirSync(join(pc.repo, 'src')).sort()).toEqual(Object.keys(SOURCES).sort());
  expect(pc.calls('spannercg drop-repo')).toEqual([`spannercg drop-repo ${repoId} --yes`]);
  expect(pc.container()?.running).toBe(true);

  await quit();
  expect(pc.calls('docker stop')).toEqual([expect.stringContaining('-t 120')]);
  await expect.poll(() => pc.container()).toMatchObject({ running: false, exit: 0 });
});

test('declined: nothing is installed or downloaded, and nothing is removed', async () => {
  const w = await open('deny');
  await w.turnOn();
  await w.openSettings();
  await expect(w.overall).toContainText('spannercg is not installed');
  await w.shot('declined');
  // Asked again, because the person asks for it.
  await w.choose('Set up spannercg');
  await w.openSettings();
  await expect(w.overall).toContainText('spannercg is not installed');
  await expect(w.overall.getByRole('button', { name: 'Install' })).toBeVisible();
  // Not one program ran, so no install and no download either.
  expect(pc.calls()).toEqual([]);

  // With a spannercg of their own the project gets an index, and the next question is the licence.
  pc.installSpannercg();
  await w.overall.getByRole('button', { name: 'Install' }).click();
  await expect(w.project).toContainText(/Indexed .*\d/, { timeout: 30_000 });
  await expect(w.overall).toContainText('spannercg is ready; no database is connected');
  const looks = pc.calls('spannercg repos').length;
  await w.overall.getByRole('button', { name: 'Use local Spanner Omni' }).click();
  // It looks at the connection when it starts, and again once the licence was declined.
  await expect.poll(() => pc.calls('spannercg repos').length).toBeGreaterThanOrEqual(looks + 2);
  expect(pc.calls('docker version')).toHaveLength(1);
  await expect(w.overall).toContainText('spannercg is ready; no database is connected');

  await w.choose('Remove spannercg index…');
  await expect(w.page.getByText('Nothing was changed.')).toBeVisible();
  expect(await w.items()).toEqual(READY);
  expect(existsSync(join(pc.repo, '.spannercg'))).toBe(true);

  await quit();
  expect(pc.calls('npm')).toEqual([]);
  expect(pc.calls('docker').filter((c) => !/^docker (context inspect|version) /.test(c))).toEqual([]);
  expect(pc.calls('spannercg uninit')).toEqual([]);
});

test('failing: an index that could not be published says why, and Retry finishes it', async () => {
  pc.installSpannercg();
  pc.connectOwnOmni('localhost:15000');
  pc.set('hold-index');
  const w = await open('accept');
  await w.turnOn();
  await w.openSettings();
  await expect(w.overall).toContainText('spannercg is connected to a database');
  await expect(w.project).toContainText('Indexing…');
  // The database goes away while the project is indexed.
  pc.set('database-down');
  pc.off('hold-index');
  await expect(w.project).toContainText('Indexing failed', { timeout: 30_000 });
  await expect(w.project).toContainText('ECONNREFUSED');
  await w.shot('failed');

  // The Projects sidebar says it too, and leads there.
  await w.go('Agents');
  await w.page.getByRole('complementary', { name: 'Projects' }).getByRole('button', { name: 'spannercg: Indexing failed' }).click();
  expect(pc.published()).toEqual({});
  pc.off('database-down');
  await w.project.getByRole('button', { name: 'Retry: shop' }).click();
  await expect(w.project).toContainText(/Indexed .*\d/, { timeout: 30_000 });
  await expect(w.project).toContainText(/In the database as "shop-\w{10}"/);
  expect(Object.values(pc.published())).toEqual([expect.arrayContaining(['chargeCard'])]);

  await quit();
  // Their own program and database: nothing to install, and no container of oIDE's.
  expect([...pc.calls('npm'), ...pc.calls('docker')]).toEqual([]);
});
