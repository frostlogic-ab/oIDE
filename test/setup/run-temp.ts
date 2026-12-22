import { mkdtempSync, realpathSync, rmSync, utimesSync } from 'node:fs';
import { lstat, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Vitest `globalSetup` (wiki testing.md, "Load and flakes"): one temp folder per run. Many tests, and what they
 * start, leave folders in the temp folder; those of every run together (1.38 million) made file-writing tests time
 * out. Vitest calls the default export in its main process before the first worker starts, so the workers and their
 * children inherit `TEMP`, `TMP` and `TMPDIR`, and whatever they leave goes when the run ends.
 */

/** Short on purpose: worktrees and repositories below it must stay under Windows' 260-character path limit. */
const PREFIX = 'oide-vt-';
/** Exactly what `mkdtemp` makes of the prefix, so no other file in the temp folder can match. */
const RUN_FOLDER = /^oide-vt-[A-Za-z0-9]{6}$/;
const KEYS = ['TMPDIR', 'TEMP', 'TMP'] as const;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** Deletes the run folders in `base` that a killed run left more than a day ago, and nothing else. Never throws. */
export async function sweepRunFolders(base: string, now = Date.now()): Promise<void> {
  const names = await readdir(base).catch(() => [] as string[]);
  for (const name of names.filter((n) => RUN_FOLDER.test(n))) {
    const dir = join(base, name);
    try {
      const info = await lstat(dir);
      if (info.isDirectory() && now - info.mtimeMs > DAY) await rm(dir, { recursive: true, force: true });
    } catch {
      // Still held, or another run is deleting it too: the next run tries again.
    }
  }
}

/** Makes the run's folder in the current temp folder and points the environment at it; the result undoes both. */
export default function setup(): () => Promise<void> {
  const base = realpathSync.native(tmpdir());
  const before = KEYS.map((key) => [key, process.env[key]] as const);
  const dir = mkdtempSync(join(base, PREFIX));
  for (const key of KEYS) process.env[key] = dir;

  // Not awaited here: listing a temp folder with a million entries takes a second.
  const swept = sweepRunFolders(base);

  // `pnpm test:watch` can stay open for days: keep its folder young, or another run's sweep would take it.
  const keepYoung = setInterval(() => {
    try {
      utimesSync(dir, new Date(), new Date());
    } catch {}
  }, HOUR);
  keepYoung.unref();

  // Vitest runs the teardown before it stops its workers, and not at all when it exits early (Ctrl+C, a close that
  // timed out). The last try is when the process ends; what is still held then waits for a later run's sweep.
  const lastTry = () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  };
  process.once('exit', lastTry);

  return async () => {
    clearInterval(keepYoung);
    // Watch mode restarts in the same process when the config changes: the next setup needs the real temp folder.
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await swept;
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      process.off('exit', lastTry);
    } catch {
      // A file still held on Windows never fails the run.
    }
  };
}
