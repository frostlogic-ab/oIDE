import { randomUUID } from 'node:crypto';
import { rename as fsRename } from 'node:fs/promises';
import { resolve } from 'node:path';

export const newId = (): string => randomUUID();

/** Case-folded absolute path key (Windows and macOS file systems are case-insensitive by default). */
export function pathKey(p: string): string {
  let r = resolve(p);
  if (r.length > 1 && /[\\/]$/.test(r)) r = r.slice(0, -1);
  return process.platform === 'win32' || process.platform === 'darwin' ? r.toLowerCase() : r;
}

/** `undefined` for SQL NULL. */
export function opt<T>(v: T | null | undefined): T | undefined {
  return v === null ? undefined : v;
}

export type Row = Record<string, unknown>;

export function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}
export function num(v: unknown): number | undefined {
  return typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : undefined;
}

/** Codes Windows gives a rename onto a file that someone has open (a reader, a scanner, the indexer). */
const RENAME_BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);

/**
 * `rename` that replaces `to`, retried for a moment on Windows. There a rename cannot replace a file
 * any process has open, even for reading: a board write failed with EPERM while the UI (or another
 * service) was reading the same board.json, more often on a loaded machine. Elsewhere, and for other
 * errors, it fails at once. Waits 10 ms, doubling up to 250 ms, for at most `budgetMs` in all.
 */
export async function renameReplacing(
  from: string,
  to: string,
  o: { budgetMs?: number; platform?: NodeJS.Platform; rename?: (from: string, to: string) => Promise<void>; sleep?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  const doRename = o.rename ?? fsRename;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retry = (o.platform ?? process.platform) === 'win32';
  const budget = o.budgetMs ?? 5000;
  let waited = 0;
  for (let delay = 10; ; delay = Math.min(delay * 2, 250)) {
    try {
      await doRename(from, to);
      return;
    } catch (e) {
      if (!retry || !RENAME_BUSY.has((e as NodeJS.ErrnoException).code ?? '') || waited >= budget) throw e;
    }
    await sleep(delay);
    waited += delay;
  }
}
