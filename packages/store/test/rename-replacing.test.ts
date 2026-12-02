import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { renameReplacing } from '../src/util.js';

/**
 * Atomic writes (tmp + rename) on Windows: a rename cannot replace a file someone has open, so a
 * board write failed with EPERM while a reader had board.json open. `renameReplacing` waits a moment.
 */
const busy = (code: string) => Object.assign(new Error(code), { code });

describe('renameReplacing', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('retries EPERM, EACCES and EBUSY on Windows with growing waits, within the budget', async () => {
    const waits: number[] = [];
    let calls = 0;
    const codes = ['EPERM', 'EACCES', 'EBUSY'];
    await renameReplacing('a', 'b', {
      platform: 'win32',
      rename: async () => {
        if (calls < codes.length) throw busy(codes[calls++]!);
      },
      sleep: async (ms) => void waits.push(ms),
    });
    expect(waits).toEqual([10, 20, 40]);

    waits.length = 0;
    const err = await renameReplacing('a', 'b', { platform: 'win32', budgetMs: 500, rename: async () => Promise.reject(busy('EPERM')), sleep: async (ms) => void waits.push(ms) }).catch((e: unknown) => e);
    expect((err as NodeJS.ErrnoException).code).toBe('EPERM');
    expect(waits).toEqual([10, 20, 40, 80, 160, 250]);
  });

  it('fails at once elsewhere, and for any other error', async () => {
    let calls = 0;
    const fail = (code: string) => async () => {
      calls++;
      throw busy(code);
    };
    await expect(renameReplacing('a', 'b', { platform: 'linux', rename: fail('EPERM') })).rejects.toThrow('EPERM');
    await expect(renameReplacing('a', 'b', { platform: 'win32', rename: fail('ENOENT') })).rejects.toThrow('ENOENT');
    expect(calls).toBe(2);
  });

  it.runIf(process.platform === 'win32')('replaces a file a reader holds open once the reader closes it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'oide-rename-'));
    dirs.push(dir);
    const target = join(dir, 'board.json');
    const tmp = join(dir, 'board.json.tmp');
    writeFileSync(target, 'old');
    writeFileSync(tmp, 'new');
    const reader = await open(target, 'r');
    setTimeout(() => void reader.close(), 150);
    await renameReplacing(tmp, target);
    expect(readFileSync(target, 'utf8')).toBe('new');
  });
});
