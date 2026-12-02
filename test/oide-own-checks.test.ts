import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseOideFile } from '../packages/store/src/oide-files.js';

/**
 * oIDE gates its own agents (wiki verification.md, "oIDE's own checks"): the repository declares
 * its checks in `.oide/checks.json` and installs dependencies in each worktree through the
 * `.oide/config.json` setup line. A typo here would silently drop the gate for every agent in this
 * repo (a bad file reads as "no checks"), so this test keeps both files valid and in step with the
 * root package.json scripts.
 */

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe("oIDE's own checks", () => {
  it('declares Typecheck, Lint, Test and Wiki lint, each a root package.json script', () => {
    const { value, exists, errors } = parseOideFile('checks', read('.oide/checks.json'));
    expect(exists).toBe(true);
    expect(errors).toEqual([]);
    expect(value.checks.map((c) => [c.id, c.name, c.command])).toEqual([
      ['typecheck', 'Typecheck', 'pnpm typecheck'],
      ['lint', 'Lint', 'pnpm lint'],
      ['test', 'Test', 'pnpm test'],
      ['wiki-lint', 'Wiki lint', 'pnpm wiki:lint'],
    ]);
    const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;
    for (const c of value.checks) expect(scripts[c.command.replace(/^pnpm /, '')], c.command).toBeTruthy();
  });

  it('sets explicit timeouts, the test suite the longest', () => {
    const { value } = parseOideFile('checks', read('.oide/checks.json'));
    const t = Object.fromEntries(value.checks.map((c) => [c.id, c.timeoutSec]));
    expect(t).toEqual({ typecheck: 600, lint: 600, test: 1200, 'wiki-lint': 120 });
  });

  it('installs dependencies in each new worktree, so the checks have node_modules', () => {
    const { value, errors } = parseOideFile('config', read('.oide/config.json'));
    expect(errors).toEqual([]);
    expect(value.setup).toBe('pnpm install --frozen-lockfile --prefer-offline');
  });
});
