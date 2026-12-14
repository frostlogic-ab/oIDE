import { describe, expect, it } from 'vitest';
import type { ProjectCheck } from '@oide/protocol';
import { checksHash } from '../services/checks.js';
import { commandList } from './checks.js';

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
});
