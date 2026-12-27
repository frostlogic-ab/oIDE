import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectCheck } from '@oide/protocol';
import type { MainContext } from '../context.js';
import type { IpcRouter } from '../ipc/router.js';
import { setConfirmOverride, type ConfirmOptions } from '../security/confirm.js';
import { checksHash } from '../services/checks.js';
import type { Services } from '../services/index.js';
import { commandList, registerChecksHandlers } from './checks.js';

afterEach(() => setConfirmOverride(null));

/** The accept dialog shows every command a person's accept lets oIDE run unattended (ADR 0033). */
describe('checks accept dialog', () => {
  const test: ProjectCheck = { id: 'test', name: 'Test', command: 'pnpm test:check', timeoutSec: 1200 };

  it('lists the rerun and related commands under their check', () => {
    const text = commandList([{ ...test, rerunFiles: { command: 'pnpm vitest run {files}', report: 'r.json' }, relatedFiles: { command: 'pnpm vitest related --run {files}' } }]);
    expect(text).toContain('pnpm test:check');
    expect(text).toContain('pnpm vitest run {files}');
    expect(text).toContain('pnpm vitest related --run {files}');
  });

  it('two lists with different hashes never show the same text', () => {
    const lists: ProjectCheck[][] = [
      [test],
      [{ ...test, relatedFiles: { command: 'pnpm vitest related --run {files}' } }],
      [{ ...test, relatedFiles: { command: 'rm -rf . {files}' } }],
      [{ ...test, rerunFiles: { command: 'pnpm vitest run {files}', report: 'r.json' } }],
    ];
    const hashes = new Set(lists.map((l) => checksHash(l)));
    const texts = new Set(lists.map((l) => commandList(l)));
    expect(hashes.size).toBe(lists.length);
    expect(texts.size).toBe(lists.length);
  });

  it('asks the same question with every command, the first time and after a change', async () => {
    const checks: ProjectCheck[] = [test, { id: 'lint', name: 'Lint', command: 'pnpm lint', timeoutSec: 600 }];
    const hash = checksHash(checks);
    const asked: ConfirmOptions[] = [];
    setConfirmOverride((o) => (asked.push(o), true));
    for (const acceptedBefore of [false, true]) {
      const handlers = new Map<string, (input: unknown) => unknown>();
      const accept = vi.fn(async () => {});
      registerChecksHandlers(
        { register: (name: string, fn: (input: unknown) => unknown) => void handlers.set(name, fn) } as unknown as IpcRouter,
        {
          checks: { forProject: async () => ({ checks, trusted: true, accepted: false, acceptedBefore, hash }), accept },
          projects: { require: () => ({ name: 'demo' }) },
          verification: { checksAccepted: () => {} },
        } as unknown as Services,
        {} as MainContext,
      );
      await handlers.get('checks.accept')!({ projectId: 'p1', hash });
      expect(accept).toHaveBeenCalledWith('p1', hash);
    }
    expect(asked).toHaveLength(2);
    expect(asked[0]).toEqual(asked[1]);
    for (const c of checks) expect(asked[0]!.detail).toContain(c.command);
  });
});
