import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain .mjs tool without types
import { scrub } from '../tools/codex-fixtures/record.mjs';

/**
 * The Codex recordings (ADR 0040) hold the user's own sessions: the recorder scrubs them, and no committed fixture may
 * hold a path of the recording machine, its name, an email or an account id.
 */

const FIXTURES = fileURLToPath(new URL('../tools/codex-fixtures/fixtures/', import.meta.url));
const scrubText = scrub as (entries: unknown[], o: { cwd: string; mcpUrl?: string; home?: string; host?: string }) => string;

describe('Codex recordings', () => {
  it('scrub replaces paths, the machine, the MCP secret and account ids, and refuses account data it cannot replace', () => {
    const out = scrubText(
      [
        { dir: 'out', msg: { method: 'thread/start', params: { cwd: 'C:\\Users\\someone\\tmp\\rec', config: { 'mcp_servers.oide.url': 'http://127.0.0.1:9/mcp/a', 'mcp_servers.oide.http_headers': { 'X-Oide-Secret': 'rec-secret' } } } } },
        { dir: 'in', msg: { id: 4, result: { rateLimits: { accountId: '6cd10318-aaaa' }, serverName: 'BOX-1' } } },
      ],
      { cwd: 'C:\\Users\\someone\\tmp\\rec', mcpUrl: 'http://127.0.0.1:9/mcp/a', home: 'C:\\Users\\someone', host: 'BOX-1' },
    );
    expect(out).not.toMatch(/someone|BOX-1|rec-secret|6cd10318/);
    expect(out).toContain('<ACCOUNT_ID>');
    expect(out).toContain('<MCP_SECRET>');
    expect(() => scrubText([{ dir: 'in', msg: { result: { account: { email: 'a@example.com' } } } }], { cwd: '/x', home: '/home/someone', host: 'h' })).toThrow(/account data/);
  });

  it('no committed fixture holds account data or the recording machine', () => {
    const files = readdirSync(FIXTURES);
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const text = readFileSync(join(FIXTURES, f), 'utf8');
      expect(text, f).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}/);
      expect(text, f).not.toMatch(/"(?:userId|accountId|chatgptAccountId|workspaceId|orgId|organizationId)"\s*:\s*(?!"<ACCOUNT_ID>"|null\b)/i);
      expect(text, f).not.toMatch(/"installationId"\s*:\s*"(?!<INSTALLATION_ID>)/);
      expect(text, f).not.toMatch(/[A-Z]:\\\\Users\\\\(?!<)/);
    }
  });
});
