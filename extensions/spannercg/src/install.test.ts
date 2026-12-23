import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { CLI_FILES, createInstaller, INSTALL, installFailure, nodeIsSupported, NPM_CI_ARGS, OPEN_NODEJS, startInstaller } from '../dist/install.js';
import { PINNED, StandIn, standInContext } from './stand-in.test.helper.js';

// Every process the extension starts goes through these two, so a test can say that nothing was started.
const spawned = vi.hoisted(() => [] as string[]);
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  const counted =
    <A extends unknown[], R>(fn: (...a: A) => R) =>
    (...a: A): R => {
      spawned.push([a[0], ...(Array.isArray(a[1]) ? a[1] : [])].join(' '));
      return fn(...a);
    };
  return { ...real, spawn: counted(real.spawn as (...a: unknown[]) => ChildProcess), spawnSync: counted(real.spawnSync as (...a: unknown[]) => unknown) };
});

// Each test starts several real programs, next to other test files that do the same.
vi.setConfig({ testTimeout: 60_000 });

/** Each test has its own stand-in, so tests that do not look at `spawned` run side by side. */
const test = it.extend<{ s: StandIn }>({
  // eslint-disable-next-line no-empty-pattern -- Vitest reads the fixtures it needs from this pattern
  s: async ({}, use) => {
    const s = new StandIn();
    await use(s);
    s.dispose();
  },
});
beforeEach(() => {
  spawned.length = 0;
});

/** The extension as it starts after oIDE did: a new context on the same storage and settings. */
function start(s: StandIn, answer?: Parameters<typeof standInContext>[1], before?: ReturnType<typeof standInContext>, cliFiles?: string) {
  const c = standInContext(s.storagePath, answer);
  for (const [k, v] of before?.settings ?? []) c.settings.set(k, v);
  return { ...c, installer: createInstaller(c.ctx, { env: s.env, ...(cliFiles ? { cliFiles } : {}) }) };
}

const actions = (c: { status(): ReturnType<ReturnType<typeof standInContext>['status']> }) => c.status()?.actions?.map((a) => a.title);
const cliFolder = (s: StandIn) => readdirSync(path.join(s.storagePath, 'cli'));

/** The pinned files of another oIDE, which pins `version`. */
function filesPinning(s: StandIn, version: string): string {
  const dir = path.join(s.dir, `pins-${version}`);
  mkdirSync(dir);
  for (const f of ['package.json', 'package-lock.json']) writeFileSync(path.join(dir, f), readFileSync(path.join(CLI_FILES, f), 'utf8').replaceAll(`"${PINNED}"`, `"${version}"`));
  return dir;
}

describe('spannercg install: asking', () => {
  test('installs the pinned version after a yes, and points new agents at it', async ({ s }) => {
    const c = start(s);
    await c.installer.start();
    expect(c.status()).toMatchObject({ state: 'ok', text: `spannercg ${PINNED} is installed` });
    expect(c.settings.get('spannercg.path')).toBe(s.own());
    expect(s.npmRuns()).toEqual([`npm ${NPM_CI_ARGS.join(' ')}`]);
    expect(NPM_CI_ARGS.slice(0, 3)).toEqual(['ci', '--ignore-scripts', '--engine-strict']);
    expect(cliFolder(s)).toEqual([PINNED]);
    expect(s.output(s.own(), ['serve', '--mcp'])).toBe('["serve","--mcp"]');
    expect(c.statuses.filter((x) => x.state === 'working').length).toBeGreaterThan(0);
  });

  test('says what it installs, from where, where to, how big it is, and that agents start it', async ({ s }) => {
    const c = start(s, () => false);
    await c.installer.start();
    const [q] = c.questions;
    expect(q?.message).toContain(PINNED);
    for (const part of [`@google-cloud/spannercg ${PINNED}`, 'registry.npmjs.org', path.join(s.storagePath, 'cli', PINNED), '230 MB', 'New agents will start it']) expect(q?.detail).toContain(part);
    // oIDE refuses longer questions.
    expect(q!.detail!.length).toBeLessThan(2000);
    expect(q!.detail!.split('\n').length).toBeLessThanOrEqual(20);
  });

  test('starts and downloads nothing before the answer', async ({ s }) => {
    let atQuestion: { spawned: string[]; files: string[] } | undefined;
    const c = start(s, () => {
      atQuestion = { spawned: [...spawned], files: readdirSync(s.storagePath) };
      return true;
    });
    await c.installer.start();
    expect(atQuestion).toEqual({ spawned: [], files: [] });
    expect(spawned.some((x) => x.includes('npm'))).toBe(true);
  });

  test('after Cancel runs no process, shows Install, and does not ask at the next start', async ({ s }) => {
    const c = start(s, () => false);
    await c.installer.start();
    expect(spawned).toEqual([]);
    expect(c.status()).toMatchObject({ state: 'attention', text: 'spannercg is not installed', actions: [{ command: INSTALL, title: 'Install' }] });
    expect(c.settings.size).toBe(0);

    const next = start(s, () => true, c);
    await next.installer.start();
    expect(next.questions).toEqual([]);
    expect(spawned).toEqual([]);
    expect(next.status()?.text).toBe('spannercg is not installed');

    await next.installer.install();
    expect(next.questions).toHaveLength(1);
    expect(next.status()).toMatchObject({ state: 'ok', text: `spannercg ${PINNED} is installed` });
  });

  test('registers its buttons and does not make the activation wait for the answer', ({ s }) => {
    vi.stubEnv('PATH', '');
    vi.stubEnv('Path', '');
    try {
      const c = standInContext(s.storagePath, () => new Promise<boolean>(() => undefined));
      startInstaller(c.ctx);
      expect([...c.commands.keys()]).toEqual([INSTALL, OPEN_NODEJS]);
      void c.commands.get(OPEN_NODEJS)?.();
      expect(c.opened).toEqual(['https://nodejs.org/']);
      for (const d of c.ctx.subscriptions) d.dispose();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe.concurrent("spannercg install: the person's own CLI", () => {
  test('uses one on PATH as it is, without asking', async ({ s }) => {
    const program = s.cli('0.1.7');
    const before = readFileSync(program, 'utf8');
    const c = start(s);
    await c.installer.start();
    await c.installer.install();
    expect(c.status()).toMatchObject({ state: 'ok', text: 'Using your own spannercg 0.1.7' });
    expect(c.status()?.detail).toContain(program);
    expect(c.questions).toEqual([]);
    expect(s.npmRuns()).toEqual([]);
    expect(c.settings.size).toBe(0);
    expect(readFileSync(program, 'utf8')).toBe(before);
  });

  test('uses the path the person set before one on PATH, and never replaces it', async ({ s }) => {
    s.cli('0.1.7');
    const mine = s.cli('0.1.5', path.join(s.dir, 'mine'));
    const c = start(s);
    c.settings.set('spannercg.path', mine);
    await c.installer.start();
    expect(c.status()?.text).toBe('Using your own spannercg 0.1.5');
    expect(c.settings.get('spannercg.path')).toBe(mine);
    expect(c.questions).toEqual([]);
  });

  test('reports a set path that does not start, instead of installing over it', async ({ s }) => {
    const c = start(s);
    const wrong = path.join(s.dir, 'gone', 'spannercg');
    c.settings.set('spannercg.path', wrong);
    await c.installer.start();
    await c.installer.install();
    expect(c.status()).toMatchObject({ state: 'error', text: 'The program in spannercg.path does not start' });
    expect(c.settings.get('spannercg.path')).toBe(wrong);
    expect(c.questions).toEqual([]);
    expect(s.npmRuns()).toEqual([]);
  });

  test('keeps a path the person sets while the install runs', async ({ s }) => {
    const mine = s.cli('0.1.5', path.join(s.dir, 'mine'));
    const c = start(s, () => {
      c.settings.set('spannercg.path', mine);
      return true;
    });
    await c.installer.start();
    expect(c.settings.get('spannercg.path')).toBe(mine);
    expect(c.status()?.text).toBe('Using your own spannercg 0.1.5');
  });
});

describe.concurrent('spannercg install: failures', () => {
  it.each<[string, (s: StandIn) => void, string, string[]]>([
    ['no Node.js', (s) => s.remove('node'), 'spannercg needs Node.js, which was not found', ['Retry', 'Open nodejs.org']],
    ['no npm', (s) => s.remove('npm'), 'npm was not found; it comes with Node.js', ['Retry', 'Open nodejs.org']],
    ['Node.js 22.15', (s) => s.node('v22.15.1'), 'spannercg needs Node.js 22.16 or later (not 23); this computer has v22.15.1', ['Retry', 'Open nodejs.org']],
    ['no network', (s) => s.npm('ENOTFOUND'), 'No connection to the npm registry', ['Retry']],
    ['a full disk', (s) => s.npm('ENOSPC'), 'The disk is full: spannercg needs about 230 MB', ['Retry']],
    ['a policy', (s) => s.npm('E403'), 'A policy on this computer or network blocked the install', ['Retry']],
    ['a wrong checksum', (s) => s.npm('EINTEGRITY'), 'A download did not match its checksum, so nothing was installed', ['Retry']],
    ['a copy that does not start', (s) => s.npm('broken'), 'spannercg was downloaded but does not start', ['Retry']],
  ])('%s: one readable line, no copy left, and Retry works without asking again', async (_what, breakIt, text, buttons) => {
    const s = new StandIn();
    onTestFinished(() => s.dispose());
    breakIt(s);
    const c = start(s);
    await c.installer.start();
    expect(c.status()).toMatchObject({ state: 'error', text });
    expect(actions(c)).toEqual(buttons);
    expect(existsSync(s.own())).toBe(false);
    if (existsSync(path.join(s.storagePath, 'cli'))) expect(cliFolder(s)).toEqual([]);
    expect(c.settings.size).toBe(0);

    s.node();
    s.npm('ok');
    await c.installer.install();
    expect(c.questions).toHaveLength(1);
    expect(c.status()).toMatchObject({ state: 'ok', text: `spannercg ${PINNED} is installed` });
  });

  test('an interrupted install leaves no usable-looking copy; the next start says so and Retry finishes it', async ({ s }) => {
    s.npm('hang');
    const c = start(s);
    const job = c.installer.start();
    await vi.waitFor(() => expect(s.npmRuns()).toHaveLength(1), { timeout: 15_000 });
    c.installer.dispose();
    await job;
    expect(existsSync(s.own())).toBe(false);
    expect(c.settings.size).toBe(0);
    // What a killed oIDE leaves behind.
    mkdirSync(path.join(s.storagePath, 'cli', '.staging-left', 'bin'), { recursive: true });

    s.npm('ok');
    const next = start(s, () => true, c);
    await next.installer.start();
    expect(next.status()).toMatchObject({ state: 'attention', text: 'The install of spannercg did not finish' });
    expect(actions(next)).toEqual(['Retry']);
    expect(cliFolder(s)).toEqual([]);
    await next.installer.install();
    expect(next.questions).toEqual([]);
    expect(next.status()?.state).toBe('ok');
  }, 30_000);

  test('installs again when its own copy is damaged', async ({ s }) => {
    const c = start(s);
    await c.installer.start();
    writeFileSync(path.join(s.storagePath, 'cli', PINNED, 'node_modules', '@google-cloud', 'spannercg', 'dist', 'bin', 'codegraph.js'), 'process.exit(1)');
    const next = start(s, undefined, c);
    await next.installer.start();
    expect(next.status()).toMatchObject({ state: 'error', text: "oIDE's copy of spannercg does not start" });
    await next.installer.install();
    expect(next.status()).toMatchObject({ state: 'ok', text: `spannercg ${PINNED} is installed` });
    expect(cliFolder(s)).toEqual([PINNED]);
  });
});

describe.concurrent('spannercg install: a newer pinned version', () => {
  test('asks once, updates its own copy and removes the old one at the next start', async ({ s }) => {
    const c = start(s);
    await c.installer.start();
    const newer = filesPinning(s, '0.2.0');

    const declined = start(s, () => false, c, newer);
    await declined.installer.start();
    expect(declined.questions[0]?.message).toContain(`from ${PINNED} to 0.2.0`);
    expect(declined.status()).toMatchObject({ state: 'ok', text: `spannercg ${PINNED} is installed; version 0.2.0 is available` });
    expect(actions(declined)).toEqual(['Update']);
    expect(declined.settings.get('spannercg.path')).toBe(s.own());

    const again = start(s, () => true, declined, newer);
    await again.installer.start();
    expect(again.questions).toEqual([]);
    await again.installer.install();
    expect(again.status()).toMatchObject({ state: 'ok', text: 'spannercg 0.2.0 is installed' });
    expect(again.settings.get('spannercg.path')).toBe(s.own('0.2.0'));
    // Agents that run now still use the old copy.
    expect(existsSync(s.own())).toBe(true);

    await start(s, undefined, again, newer).installer.start();
    expect(cliFolder(s)).toEqual(['0.2.0']);
  });

  test('keeps the old copy in use when the update fails', async ({ s }) => {
    const c = start(s);
    await c.installer.start();
    s.npm('ENOTFOUND');
    const next = start(s, undefined, c, filesPinning(s, '0.2.0'));
    await next.installer.start();
    expect(next.status()).toMatchObject({ state: 'error', text: 'No connection to the npm registry' });
    expect(next.status()?.detail).toContain(`Agents keep using spannercg ${PINNED}.`);
    expect(next.settings.get('spannercg.path')).toBe(s.own());
    expect(existsSync(s.own())).toBe(true);
  });
});

describe('spannercg install: rules', () => {
  it('pins one exact version, and the lockfile has a checksum for every package', () => {
    const read = (f: string) => JSON.parse(readFileSync(path.join(CLI_FILES, f), 'utf8'));
    expect(read('package.json').dependencies).toEqual({ '@google-cloud/spannercg': PINNED });
    const packages = Object.entries(read('package-lock.json').packages as Record<string, { version: string; integrity?: string; resolved?: string; engines?: { node: string } }>).filter(([k]) => k);
    expect(packages.filter(([, p]) => !p.integrity?.startsWith('sha512-') || !p.resolved?.startsWith('https://registry.npmjs.org/')).map(([k]) => k)).toEqual([]);
    const cli = packages.find(([k]) => k === 'node_modules/@google-cloud/spannercg')?.[1];
    expect(cli?.version).toBe(PINNED);
    // `nodeIsSupported` follows this range.
    expect(cli?.engines?.node).toBe('^22.16.0 || >=24.0.0');
  });

  it('knows the supported Node.js versions', () => {
    expect(['v22.16.0', 'v22.21.1', 'v24.0.0', 'v26.1.0'].filter((v) => !nodeIsSupported(v))).toEqual([]);
    expect(['v18.20.0', 'v22.15.1', 'v23.11.0', '', 'nonsense'].filter(nodeIsSupported)).toEqual([]);
  });

  it('reads the failure from npm or from the system', () => {
    expect(installFailure('npm error code EBADENGINE\nnpm error notsup Required: …', undefined)).toMatchObject({ message: 'spannercg needs Node.js 22.16 or later (not 23)', node: true });
    expect(installFailure('npm ERR! code ETIMEDOUT', undefined).message).toMatch(/^No connection/);
    expect(installFailure('npm error code UNABLE_TO_GET_ISSUER_CERT_LOCALLY', undefined).message).toMatch(/^A policy/);
    expect(installFailure('This program is blocked by group policy.', undefined).message).toMatch(/^A policy/);
    expect(installFailure('ENOSPC: no space left on device, write', 'ENOSPC').message).toMatch(/^The disk is full/);
    expect(installFailure('npm error something else', undefined)).toMatchObject({ message: 'spannercg could not be installed', detail: 'npm error something else' });
  });
});
