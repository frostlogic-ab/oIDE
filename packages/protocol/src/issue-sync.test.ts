import { describe, expect, it } from 'vitest';
import { defaultBoard, applyBoardOps } from './board.js';
import { cardIssueUrl, issueProperty, parseIssueUrl, sameRepo } from './issue-sync.js';

describe('GitHub issue links (kanban-boards.md › Sources)', () => {
  it('parses https issue URLs on github.com and GitHub Enterprise hosts', () => {
    expect(parseIssueUrl('https://github.com/Owner/Repo/issues/12')).toEqual({ host: 'github.com', owner: 'Owner', repo: 'Repo', number: 12 });
    expect(parseIssueUrl('https://GHE.example.com/a/b.c/issues/3')).toEqual({ host: 'ghe.example.com', owner: 'a', repo: 'b.c', number: 3 });
  });

  it('refuses anything else: other schemes, pull requests, queries, credentials, bad numbers', () => {
    for (const bad of [
      'http://github.com/o/r/issues/1',
      'https://github.com/o/r/pull/1',
      'https://github.com/o/r/issues/1?x=1',
      'https://github.com/o/r/issues/1#c',
      'https://u:p@github.com/o/r/issues/1',
      'https://github.com/o/r/issues/0',
      'https://github.com/o/r/issues/01',
      'https://github.com/o/r/issues/1/x',
      'javascript:alert(1)',
      'not a url',
    ]) {
      expect(parseIssueUrl(bad)).toBeUndefined();
    }
  });

  it('compares repositories the way GitHub does (owner and name ignore case)', () => {
    const a = parseIssueUrl('https://github.com/Owner/Repo/issues/1')!;
    expect(sameRepo(a, { host: 'github.com', owner: 'owner', repo: 'repo' })).toBe(true);
    expect(sameRepo(a, { host: 'github.com', owner: 'owner', repo: 'other' })).toBe(false);
    expect(sameRepo(a, { host: 'ghe.example.com', owner: 'Owner', repo: 'Repo' })).toBe(false);
  });

  it("reads a card's issue link from the Issue property (any case), only when it is an issue URL", () => {
    let n = 0;
    const newId = (p: string) => `${p}_${++n}`;
    const out = applyBoardOps(
      defaultBoard(newId),
      [
        { op: 'add_property', name: 'issue', type: 'url' },
        { op: 'add_card', title: 'A', props: { issue: 'https://github.com/o/r/issues/5' } },
        { op: 'add_card', title: 'B', props: { issue: 'https://example.com/x' } },
      ],
      { author: 'user', newId },
    ).board;
    expect(issueProperty(out)?.name).toBe('issue');
    expect(cardIssueUrl(out, out.cards[0]!)).toBe('https://github.com/o/r/issues/5');
    expect(cardIssueUrl(out, out.cards[1]!)).toBeUndefined();
  });
});
