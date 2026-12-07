import { describe, expect, it } from 'vitest';
import { matchesWords, queryWords } from './search';

describe('queryWords', () => {
  it('splits on spaces, dashes and underscores, lower-cased', () => {
    expect(queryWords('  Auto-Merge  main_branch ')).toEqual(['auto', 'merge', 'main', 'branch']);
  });

  it('is empty for a blank query', () => {
    expect(queryWords('')).toEqual([]);
    expect(queryWords('   ')).toEqual([]);
    expect(queryWords(' - _ ')).toEqual([]);
  });
});

describe('matchesWords', () => {
  const hay = 'Flaky checks: hold the gate';

  it('an empty query matches everything', () => {
    expect(matchesWords(hay, queryWords(''))).toBe(true);
    expect(matchesWords('', [])).toBe(true);
  });

  it('word order does not matter', () => {
    expect(matchesWords(hay, queryWords('gate flaky'))).toBe(true);
    expect(matchesWords(hay, queryWords('flaky gate'))).toBe(true);
  });

  it('every word must match', () => {
    expect(matchesWords(hay, queryWords('gate billing'))).toBe(false);
  });

  it('is case-insensitive and matches inside words', () => {
    expect(matchesWords(hay, queryWords('FLAK GAT'))).toBe(true);
  });

  it('"auto merge" matches "auto-merge" and the other way round', () => {
    expect(matchesWords('accept landing auto-merge merge method', queryWords('auto merge'))).toBe(true);
    expect(matchesWords('turn on auto merge', queryWords('auto-merge'))).toBe(true);
    expect(matchesWords('snake_case_name', queryWords('case snake'))).toBe(true);
  });

  it('searches several fields as one', () => {
    expect(matchesWords(['Fix the login', 'oide/fix-login', 'billing'], queryWords('billing login'))).toBe(true);
  });
});
