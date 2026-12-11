import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Git } from '@oide/git';
import { defaultInstall, defaultSetup, setupKeyAt } from './default-setup.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function worktree(files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'oide-default-setup-'));
  dirs.push(dir);
  for (const f of files) writeFileSync(join(dir, f), `${f}\n`);
  return dir;
}

describe('defaultSetup: the install line from the lockfile', () => {
  it.each([
    ['pnpm-lock.yaml', 'pnpm install --frozen-lockfile --prefer-offline'],
    ['package-lock.json', 'npm ci'],
    ['yarn.lock', 'yarn install --frozen-lockfile'],
    ['bun.lock', 'bun install --frozen-lockfile'],
    ['bun.lockb', 'bun install --frozen-lockfile'],
  ])('%s → %s', async (lockfile, command) => {
    expect(await defaultSetup(worktree([lockfile]))).toBe(command);
    expect(await defaultInstall(worktree([lockfile]))).toEqual({ lockfile, command });
  });

  it('yarn berry (a .yarnrc.yml) installs with --immutable, yarn classic with --frozen-lockfile', async () => {
    expect(await defaultSetup(worktree(['yarn.lock', '.yarnrc.yml']))).toBe('yarn install --immutable');
    expect(await defaultSetup(worktree(['yarn.lock']))).toBe('yarn install --frozen-lockfile');
  });

  it('several lockfiles: pnpm, then npm, then yarn, then bun', async () => {
    expect(await defaultSetup(worktree(['bun.lockb', 'yarn.lock', 'package-lock.json', 'pnpm-lock.yaml']))).toBe('pnpm install --frozen-lockfile --prefer-offline');
    expect(await defaultSetup(worktree(['bun.lock', 'yarn.lock', 'package-lock.json']))).toBe('npm ci');
    expect(await defaultSetup(worktree(['bun.lock', 'yarn.lock', '.yarnrc.yml']))).toBe('yarn install --immutable');
    expect(await defaultInstall(worktree(['bun.lockb', 'bun.lock']))).toEqual({ lockfile: 'bun.lock', command: 'bun install --frozen-lockfile' });
  });

  it('no lockfile, or a folder by that name, or no folder at all → undefined', async () => {
    expect(await defaultSetup(worktree(['package.json']))).toBeUndefined();
    const dir = worktree([]);
    mkdirSync(join(dir, 'pnpm-lock.yaml'));
    expect(await defaultSetup(dir)).toBeUndefined();
    expect(await defaultSetup(join(dir, 'missing'))).toBeUndefined();
  });

  it('never touches the lockfile', async () => {
    const dir = worktree(['pnpm-lock.yaml']);
    await defaultSetup(dir);
    expect(readFileSync(join(dir, 'pnpm-lock.yaml'), 'utf8')).toBe('pnpm-lock.yaml\n');
  });
});

describe('setupKeyAt: what a commit needs installed', () => {
  it('changes with the command and the committed lockfiles only, and is the same for a checkout with other line endings', async () => {
    const dir = worktree(['yarn.lock', 'a.txt']);
    const git = new Git({ cwd: dir });
    const commit = async () => {
      await git.run(['add', '-A']);
      await git.run(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'x']);
      return (await git.revParse('HEAD'))!;
    };
    await git.run(['init', '-q']);
    await git.run(['config', 'core.autocrlf', 'true']);
    const install = { installDependencies: true };
    const first = await commit();
    const key = await setupKeyAt(dir, first, install);
    expect(key).toMatch(/^yarn install --frozen-lockfile\|[0-9a-f]{64}$/);
    expect(await setupKeyAt(dir, first, { ...install, setup: 'make deps' })).toMatch(/^make deps\|/);
    expect(await setupKeyAt(dir, first, { installDependencies: false })).toBeUndefined();

    writeFileSync(join(dir, 'a.txt'), 'other\n');
    writeFileSync(join(dir, 'yarn.lock'), 'yarn.lock\r\n');
    expect(await setupKeyAt(dir, await commit(), install)).toBe(key);
    writeFileSync(join(dir, 'yarn.lock'), 'a new dependency\n');
    const changed = await setupKeyAt(dir, await commit(), install);
    expect(changed).not.toBe(key);
    // Yarn 2+: another install line.
    writeFileSync(join(dir, '.yarnrc.yml'), '');
    expect(await setupKeyAt(dir, await commit(), install)).toBe(changed!.replace('--frozen-lockfile', '--immutable'));
    rmSync(join(dir, 'yarn.lock'));
    const none = await commit();
    expect(await setupKeyAt(dir, none, install)).toBeUndefined();
    // An earlier commit keeps its own.
    expect(await setupKeyAt(dir, first, install)).toBe(key);
  });
});
