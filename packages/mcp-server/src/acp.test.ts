import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { PermissionRequest } from '@oide/protocol';
import { acpServers, OideMcpServer } from './server.js';
import { suggestRule, summarizeTool } from './rules.js';

/** What oIDE's MCP server gives ACP agents (Antigravity, ADR 0030). */

const servers: OideMcpServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

async function setup(opts: { maxPending?: number } = {}) {
  const appDataDir = mkdtempSync(join(tmpdir(), 'oide-mcp-acp-'));
  const server = new OideMcpServer({ appDataDir, ...(opts.maxPending ? { maxPendingPerAgent: opts.maxPending } : {}) });
  servers.push(server);
  await server.start();
  const requests: PermissionRequest[] = [];
  const resolved: Array<[string, string]> = [];
  const reg = await server.registerAgent(
    'agent-1',
    { onPermissionRequest: (r) => requests.push(r), onPermissionResolved: (id, b) => resolved.push([id, b]), onReview: () => undefined },
    { github: { type: 'http', url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer gh-token' } }, legacy: { type: 'sse', url: 'http://127.0.0.1:9/sse' }, db: { command: 'db-server', args: ['--url', '${DB_URL}'], env: { MODE: 'ro' } } },
    { projectId: 'p1' },
  );
  return { server, reg, requests, resolved, appDataDir };
}

describe('registerAgent for ACP agents', () => {
  it('returns the servers in session/new form, oIDE first, with the secrets filled in and SSE left out', async () => {
    const { reg } = await setup();
    expect(reg.acpServers[0]).toEqual({ type: 'http', name: 'oide', url: reg.url, headers: [{ name: 'X-Oide-Secret', value: reg.secret }] });
    expect(reg.acpServers.find((s) => s.name === 'github')).toEqual({ type: 'http', name: 'github', url: 'http://127.0.0.1:9/mcp', headers: [{ name: 'Authorization', value: 'Bearer gh-token' }] });
    expect(reg.acpServers.find((s) => s.name === 'legacy')).toBeUndefined();
    expect(reg.acpServers.find((s) => s.name === 'db')).toEqual({ name: 'db', command: 'db-server', args: ['--url', ''], env: [{ name: 'MODE', value: 'ro' }] });
    // The file for the Claude Code CLI still carries placeholders only.
    expect(readFileSync(reg.mcpConfigPath, 'utf8')).not.toContain(reg.secret);
  });

  it('gives a server started through the launcher the handshake secret in its own env, and never its secrets', async () => {
    const appDataDir = mkdtempSync(join(tmpdir(), 'oide-mcp-acp-'));
    const server = new OideMcpServer({ appDataDir, nodeBinary: process.execPath });
    servers.push(server);
    await server.start();
    const reg = await server.registerAgent(
      'agent-1',
      { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined },
      { db: { command: 'db-server', args: ['--token', '${DB_TOKEN}'], env: { MODE: 'ro' } } },
      { projectId: 'p1', secretEnv: { DB_TOKEN: 'tok-123' } },
    );
    const db = reg.acpServers.find((s) => s.name === 'db');
    // agy gets no oIDE env, so the launcher could not authenticate without it (a 401 and no server).
    expect(db).toMatchObject({ command: process.execPath, env: [{ name: 'OIDE_MCP_HANDSHAKE', value: reg.secret }] });
    expect(JSON.stringify(reg.acpServers)).not.toContain('tok-123');
    // The Claude Code CLI's file is unchanged: no env on the launcher entry, no secret.
    const file = readFileSync(reg.mcpConfigPath, 'utf8');
    expect(JSON.parse(file).mcpServers.db.env).toBeUndefined();
    expect(file).not.toContain(reg.secret);
  });

  it('leaves out servers whose tools would look like oIDE’s own (mcp_oide_…)', () => {
    const out = acpServers({ oide: { type: 'http', url: 'http://o' }, oide_board: { type: 'http', url: 'http://x' }, OIDE_x: { command: 'y' }, 'oide-z': { command: 'y' }, db: { command: 'z' } }, {});
    expect(out.map((s) => s.name)).toEqual(['oide', 'db']);
  });

  it('acpServers leaves alwaysLoad out: it is an option of the Claude Code CLI only', async () => {
    const s = { command: 'x', args: ['serve'], env: { A: '1' } };
    expect(acpServers({ s: { ...s, alwaysLoad: true } }, {})).toEqual([{ name: 's', command: 'x', args: ['serve'], env: [{ name: 'A', value: '1' }] }]);
    expect(acpServers({ s: { ...s, alwaysLoad: true } }, {})).toEqual(acpServers({ s }, {}));
    // Also through registerAgent, for a server started directly and one started through the launcher.
    const server = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-mcp-acp-')), nodeBinary: process.execPath });
    servers.push(server);
    await server.start();
    const reg = await server.registerAgent(
      'agent-1',
      { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined },
      { s: { ...s, alwaysLoad: true }, launched: { command: 'db', args: ['${TOKEN}'], alwaysLoad: true } },
      { secretEnv: { TOKEN: 't' } },
    );
    expect(reg.acpServers.map((x) => x.name)).toEqual(['oide', 's', 'launched']);
    expect(JSON.stringify(reg.acpServers)).not.toContain('alwaysLoad');
  });

  it('acpServers fills placeholders from the env and keeps unknown ones empty', () => {
    expect(acpServers({ s: { command: 'x', args: ['${A}', '${B:-dflt}', '${C}'] } }, { A: 'a' })).toEqual([{ name: 's', command: 'x', args: ['a', 'dflt', ''], env: [] }]);
  });

  it('acpServers fills placeholders in urls and commands too, as the Claude Code CLI expands them', () => {
    const out = acpServers({ h: { type: 'http', url: 'https://${HOST:-api.example.invalid}/mcp?k=${KEY}' }, s: { command: '${BIN}/server' } }, { KEY: 'k1', BIN: '/opt/x' });
    expect(out).toEqual([
      { type: 'http', name: 'h', url: 'https://api.example.invalid/mcp?k=k1', headers: [] },
      { name: 's', command: '/opt/x/server', args: [], env: [] },
    ]);
    // No value and no default: kept as written, not emptied (`${HOME}/bin/srv` must not become `/bin/srv`).
    expect(acpServers({ s: { command: '${HOME}/bin/srv' } }, {})[0]).toMatchObject({ command: '${HOME}/bin/srv' });
  });
});

describe('requestPermission (ACP session/request_permission)', () => {
  it('shows the same prompt as a Claude Code agent and resolves with the exact answer', async () => {
    const { server, requests, resolved } = await setup();
    const p = server.requestPermission('agent-1', 'run_command', { CommandLine: 'git status' }, 'call_1');
    await new Promise((r) => setTimeout(r, 0));
    expect(requests[0]).toMatchObject({ agentId: 'agent-1', toolName: 'run_command', toolUseId: 'call_1', summary: 'Run git status', suggestedRule: 'run_command(git status)' });
    expect(server.answer('perm-not-it', { requestId: 'perm-not-it', behavior: 'allow', always: false })).toBe(false);
    expect(server.answer(requests[0]!.requestId, { requestId: requests[0]!.requestId, behavior: 'allow', always: false })).toBe(true);
    expect(await p).toEqual({ behavior: 'allow' });
    expect(resolved).toEqual([[requests[0]!.requestId, 'allow']]);
  });

  it('denies when the turn is cancelled, when the agent goes away, and for an unknown agent', async () => {
    const { server, requests } = await setup();
    const ac = new AbortController();
    const cancelled = server.requestPermission('agent-1', 'run_command', { CommandLine: 'ls' }, 'c1', ac.signal);
    ac.abort();
    expect(await cancelled).toMatchObject({ behavior: 'deny' });
    const gone = server.requestPermission('agent-1', 'write_file', { Path: 'x' }, 'c2');
    await server.unregisterAgent('agent-1');
    expect(await gone).toMatchObject({ behavior: 'deny' });
    expect(await server.requestPermission('agent-9', 'run_command', {})).toMatchObject({ behavior: 'deny' });
    expect(requests).toHaveLength(2);
  });

  it('caps the prompts one agent may have open', async () => {
    const { server } = await setup({ maxPending: 1 });
    void server.requestPermission('agent-1', 'run_command', { CommandLine: 'a' }, 'c1');
    expect(await server.requestPermission('agent-1', 'run_command', { CommandLine: 'b' }, 'c2')).toMatchObject({ behavior: 'deny', message: expect.stringMatching(/Too many/) });
  });
});

describe('rules for Antigravity tools', () => {
  it('summarizes agy tools', () => {
    expect(summarizeTool('run_command', { CommandLine: 'npm test' })).toBe('Run npm test');
    expect(summarizeTool('edit_file', { Path: 'src/a.ts' })).toBe('Edit src/a.ts');
    expect(summarizeTool('write_file', { Path: 'b.txt' })).toBe('Write b.txt');
    expect(summarizeTool('mcp_oide_submit_for_review', {})).toBe('Submit for review');
    expect(summarizeTool('mcp_db_schema', {})).toBe('Use db_schema (MCP)');
  });

  it('suggests exact command rules, never for rule syntax or agents_start', () => {
    expect(suggestRule('run_command', { CommandLine: 'npm test' })).toBe('run_command(npm test)');
    expect(suggestRule('run_command', { CommandLine: 'npm test) run_command(*' })).toBeUndefined();
    expect(suggestRule('mcp_oide_agents_start', {})).toBeUndefined();
    expect(suggestRule('edit_file', { Path: 'x' })).toBe('edit_file');
  });
});
