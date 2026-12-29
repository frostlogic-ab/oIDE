import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectCheck } from '@oide/protocol';
import type { MainContext } from '../context.js';
import { IpcError, type IpcRouter } from '../ipc/router.js';
import { setConfirmOverride, type ConfirmOptions } from '../security/confirm.js';
import { checksHash } from '../services/checks.js';
import type { Services } from '../services/index.js';
import { askToAcceptChecks, commandList, registerChecksHandlers } from './checks.js';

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
    const emitted: unknown[] = [];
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
          localLanding: { poke: () => {} },
        } as unknown as Services,
        { emit: (event: string, payload: unknown) => void emitted.push([event, payload]) } as unknown as MainContext,
      );
      await handlers.get('checks.accept')!({ projectId: 'p1', hash });
      expect(accept).toHaveBeenCalledWith('p1', hash);
      // Every window that shows them as not accepted reads them again.
      expect(emitted.splice(0)).toEqual([['checks.listChanged', { projectId: 'p1' }]]);
    }
    expect(asked).toHaveLength(2);
    expect(asked[0]).toEqual(asked[1]);
    for (const c of checks) expect(asked[0]!.detail).toContain(c.command);
  });

  it.each([
    ['a no', { trusted: true, hash: 'h1' }, 'declined', 1],
    ['an untrusted project', { trusted: false, hash: 'h1' }, 'forbidden', 0],
    ['a list that changed since it was shown', { trusted: true, hash: 'h2' }, 'conflict', 0],
  ])('checks.accept: %s has its own code, so the window can tell Cancel from a refusal', async (_name, cur, code, asked) => {
    const confirm = vi.fn(() => false);
    setConfirmOverride(confirm);
    const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
    const accept = vi.fn(async () => {});
    registerChecksHandlers(
      { register: (name: string, fn: (input: unknown) => Promise<unknown>) => void handlers.set(name, fn) } as unknown as IpcRouter,
      { checks: { forProject: async () => ({ checks: [test], accepted: false, ...cur }), accept }, projects: { require: () => ({ name: 'demo' }) } } as unknown as Services,
      {} as MainContext,
    );
    await expect(handlers.get('checks.accept')!({ projectId: 'p1', hash: 'h1' })).rejects.toMatchObject({ code });
    expect(confirm).toHaveBeenCalledTimes(asked);
    expect(accept).not.toHaveBeenCalled();
  });

  it.each([
    ['declined', false, 'The checks were not accepted.'],
    ['changed while the question was open', true, 'changed again'],
  ])('%s: the gate, the landing queue and the windows are not told of an accept', async (_name, answer, message) => {
    setConfirmOverride(() => answer);
    const told = vi.fn();
    const accept = vi.fn(async () => {
      throw new IpcError("The project's checks changed again.", 'conflict');
    });
    const s = { checks: { accept }, verification: { checksAccepted: told }, localLanding: { poke: told } } as unknown as Services;
    await expect(askToAcceptChecks(s, { emit: told } as unknown as MainContext, { id: 'p1', name: 'demo' }, { checks: [test], hash: checksHash([test]) })).rejects.toThrow(message);
    expect(accept).toHaveBeenCalledTimes(answer ? 1 : 0);
    expect(told).not.toHaveBeenCalled();
  });
});
