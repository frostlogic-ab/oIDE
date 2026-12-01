import { describe, expect, it } from 'vitest';
import { expandPlaceholders, placeholders } from './launcher.js';
import { splitClaudeMcpName } from './rules.js';

/** Linear replacements for two regexes that backtracked polynomially (CodeQL js/polynomial-redos). */

describe('placeholders', () => {
  it('finds and expands ${VAR} and ${VAR:-default} like before', () => {
    expect(placeholders('a ${A} b ${B:-x} ${1bad} ${C')).toEqual(['A', 'B']);
    expect(expandPlaceholders('a ${A} b ${B:-x} c ${D:-} ${E}', { A: '1', E: '5' })).toBe('a 1 b x c  5');
    expect(expandPlaceholders('${A:-${B}}', {})).toBe('${B}');
    expect(expandPlaceholders('$${A}{', { A: 'z' })).toBe('$z{');
    expect(expandPlaceholders('no placeholders', { A: 'z' })).toBe('no placeholders');
  });

  it('stays fast on long strings of unclosed defaults', () => {
    const evil = '${{A:-' + '${{A:-|'.repeat(100_000);
    const t = Date.now();
    expect(placeholders(evil)).toEqual([]);
    expect(expandPlaceholders(evil, {})).toBe(evil);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

describe('splitClaudeMcpName', () => {
  it('splits like ^mcp__(.+?)__(.+)$', () => {
    expect(splitClaudeMcpName('mcp__github__create_issue')).toEqual({ server: 'github', tool: 'create_issue' });
    expect(splitClaudeMcpName('mcp__a____')).toEqual({ server: 'a', tool: '__' });
    expect(splitClaudeMcpName('mcp__a___b')).toEqual({ server: 'a', tool: '_b' });
    expect(splitClaudeMcpName('mcp____x')).toBeUndefined();
    // Same answer as the old regex on short names of every shape.
    const old = (s: string) => {
      const m = /^mcp__(.+?)__(.+)$/.exec(s);
      return m ? { server: m[1], tool: m[2] } : undefined;
    };
    for (const s of ['mcp__', 'mcp___', 'mcp____', 'mcp_____a', 'mcp__a_b__c__d', 'mcp__a_b', 'mcp__x__y', 'mcp___x__y', 'mcp__x___', 'mcp__x__y__']) expect(splitClaudeMcpName(s)).toEqual(old(s));
    expect(splitClaudeMcpName('mcp__a__')).toBeUndefined();
    expect(splitClaudeMcpName('mcp_oide_set_title')).toBeUndefined();
    expect(splitClaudeMcpName('Bash')).toBeUndefined();
  });

  it('stays fast on long a__a names', () => {
    const t = Date.now();
    splitClaudeMcpName('mcp__a__' + 'a__a'.repeat(200_000));
    expect(Date.now() - t).toBeLessThan(1000);
  });
});