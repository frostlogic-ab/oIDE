import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import setup, { sweepRunFolders } from './setup/run-temp.js';

/** One temp folder per Vitest run, deleted at its end (wiki testing.md, "Load and flakes"). */
const KEYS = ['TMPDIR', 'TEMP', 'TMP'] as const;
const HOUR = 60 * 60 * 1000;
const runTmp = tmpdir();
let base: string;

beforeEach(() => {
  base = mkdtempSync(join(runTmp, 'run-temp-'));
  for (const key of KEYS) process.env[key] = base;
});
afterEach(() => {
  for (const key of KEYS) process.env[key] = runTmp;
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function aged(name: string, hours: number, file = false): string {
  const path = join(base, name);
  if (file) writeFileSync(path, '');
  else {
    mkdirSync(join(path, 'repo'), { recursive: true });
    writeFileSync(join(path, 'repo', 'a.txt'), 'a');
  }
  const at = new Date(Date.now() - hours * HOUR);
  utimesSync(path, at, at);
  return name;
}

describe('the temp folder of a Vitest run', () => {
  it('holds this run: its workers get the folder, and the git config of env.ts is in it', () => {
    expect(basename(runTmp)).toMatch(/^oide-vt-[A-Za-z0-9]{6}$/);
    expect(dirname(dirname(process.env.GIT_CONFIG_GLOBAL!))).toBe(realpathSync.native(runTmp));
  });

  it('gives two runs their own folder, and each deletes only its own', async () => {
    const endFirst = setup();
    const first = process.env.TEMP!;
    for (const key of KEYS) expect(process.env[key]).toBe(first);
    for (const key of KEYS) process.env[key] = base;
    const endSecond = setup();
    const second = process.env.TEMP!;
    expect(second).not.toBe(first);
    writeFileSync(join(first, 'left.txt'), '');
    writeFileSync(join(second, 'left.txt'), '');

    await endFirst();
    expect(existsSync(first)).toBe(false);
    expect(existsSync(join(second, 'left.txt'))).toBe(true);
    await endSecond();
    expect(readdirSync(base)).toEqual([]);
    for (const key of KEYS) expect(process.env[key]).toBe(base);
  });

  it('deletes run folders older than a day at the next start, and nothing else', async () => {
    aged('oide-vt-aaaaaa', 25);
    const kept = [
      aged('oide-vt-bbbbbb', 23),
      aged('oide-vt-cccccc', 48, true),
      aged('oide-vt-longer-name', 48),
      aged('my-oide-vt-aaaaaa', 48),
      aged('oide-test-gitconfig-aaaaaa', 48),
      aged('notes.txt', 48, true),
    ];
    const end = setup();
    await end();
    expect(readdirSync(base).sort()).toEqual(kept.sort());
  });

  it('does not fail when the temp folder cannot be read', async () => {
    await expect(sweepRunFolders(join(base, 'missing'))).resolves.toBeUndefined();
  });
});
