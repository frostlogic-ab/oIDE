import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUNDLED_LANGUAGE_SERVERS, bundledInitializationOptions, bundledServerScript, bundledTsserver } from './index.js';

describe('bundledServerScript', () => {
  it('finds the script in the first node_modules folder that has it', () => {
    const have = new Set([join('/b', 'vscode-langservers-extracted', 'bin', 'vscode-css-language-server')]);
    expect(bundledServerScript('vscode-css-language-server', ['/a', '/b'], (p) => have.has(p))).toBe(join('/b', 'vscode-langservers-extracted', 'bin', 'vscode-css-language-server'));
    expect(bundledServerScript('vscode-css-language-server', ['/a'], (p) => have.has(p))).toBeUndefined();
  });

  it('knows only the shipped servers', () => {
    expect(bundledServerScript('gopls', ['/a'], () => true)).toBeUndefined();
    expect(bundledServerScript('constructor', ['/a'], () => true)).toBeUndefined();
    expect(Object.keys(BUNDLED_LANGUAGE_SERVERS).sort()).toEqual([
      'typescript-language-server',
      'vscode-css-language-server',
      'vscode-html-language-server',
      'vscode-json-language-server',
      'yaml-language-server',
    ]);
  });

  it('every shipped server resolves from the workspace node_modules', () => {
    const root = join(import.meta.dirname, '..', '..', '..', 'node_modules');
    for (const command of Object.keys(BUNDLED_LANGUAGE_SERVERS)) expect(bundledServerScript(command, [root]), command).toBeDefined();
  });
});

describe('bundledTsserver', () => {
  const nested = join('/b', 'typescript-language-server', 'node_modules', 'typescript', 'lib', 'tsserver.js');
  const hoisted = join('/b', 'typescript', 'lib', 'tsserver.js');

  it("prefers the server's own TypeScript, then a hoisted one that has tsserver.js", () => {
    expect(bundledTsserver(['/a', '/b'], (p) => p === nested || p === hoisted)).toBe(nested);
    expect(bundledTsserver(['/a', '/b'], (p) => p === hoisted)).toBe(hoisted);
    expect(bundledTsserver(['/a', '/b'], () => false)).toBeUndefined();
  });

  it('gives typescript-language-server a fallback tsserver, and other servers nothing', () => {
    expect(bundledInitializationOptions('typescript-language-server', ['/b'], (p) => p === nested)).toEqual({ tsserver: { fallbackPath: nested } });
    expect(bundledInitializationOptions('typescript-language-server', ['/b'], () => false)).toBeUndefined();
    expect(bundledInitializationOptions('vscode-css-language-server', ['/b'], () => true)).toBeUndefined();
  });

  it('the workspace ships a TypeScript with tsserver.js (the root one is TypeScript 7, which has none)', () => {
    const root = join(import.meta.dirname, '..', '..', '..', 'node_modules');
    const p = bundledTsserver([root]);
    expect(p).toBeDefined();
    const version = JSON.parse(readFileSync(join(dirname(dirname(p!)), 'package.json'), 'utf8')).version as string;
    expect(Number(version.split('.')[0])).toBeLessThan(7);
    expect(existsSync(p!)).toBe(true);
  });
});
