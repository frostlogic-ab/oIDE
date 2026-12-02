import { describe, expect, it } from 'vitest';
import { REVIEWER_DENY, reviewerDenyMessage } from './supervisor.js';

/** What a reviewer reads when oIDE refuses one of its requests (ADR 0034): only tools its own CLI has. */
describe('reviewerDenyMessage', () => {
  it('names Claude Code’s read tools for a Claude Code reviewer', () => {
    expect(reviewerDenyMessage('claude')).toBe(REVIEWER_DENY);
    expect(REVIEWER_DENY).toMatch(/Read, Grep, Glob and mcp__oide__review_diff/);
  });

  it('points a Codex reviewer at read-only shell commands and Codex’s names for oIDE’s tools', () => {
    const m = reviewerDenyMessage('codex');
    expect(m).toContain('read-only shell commands (cat, sed -n, rg, ls, git show, git log) and mcp__oide__review_diff');
    expect(m).toContain('mcp__oide__submit_verdict');
    expect(m).not.toMatch(/Read, Grep, Glob/);
  });

  it('points an Antigravity reviewer at its own file tools and agy’s names for oIDE’s tools', () => {
    const m = reviewerDenyMessage('antigravity');
    expect(m).toContain('your own read-only file tools and mcp_oide_review_diff');
    expect(m).toContain('mcp_oide_submit_verdict');
    expect(m).not.toMatch(/Read, Grep, Glob|mcp__oide__/);
  });
});
