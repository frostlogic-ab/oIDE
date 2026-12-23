import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { OideMcpServer } from './server.js';
import type { AgentToolHandlers, OrchestratorThreadBackend } from './types.js';

/** Looking up the thread: `thread_search` / `thread_read` are offered to and accepted from the orchestrator only. */
describe('thread_search and thread_read (orchestrator only)', () => {
  const servers: OideMcpServer[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close();
  });

  const handlers: AgentToolHandlers = { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined };
  const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;

  async function setup() {
    const calls: Array<{ tool: string; agentId: string; input: unknown }> = [];
    const backend: OrchestratorThreadBackend = {
      isOrchestrator: (id) => id === 'agt-orch',
      search: async (ctx, input) => {
        calls.push({ tool: 'search', agentId: ctx.agentId, input });
        return { note: 'past', lines: [] };
      },
      read: async (ctx, input) => {
        calls.push({ tool: 'read', agentId: ctx.agentId, input });
        return { note: 'past', lines: [], earlier: false, later: true };
      },
    };
    const server = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-mcp-thread-')), orchestratorThread: backend });
    servers.push(server);
    await server.start();
    const clients: Record<string, Client> = {};
    for (const id of ['agt-orch', 'agt-plain']) {
      const reg = await server.registerAgent(id, handlers, {}, { projectId: 'p1' });
      const client = new Client({ name: 'test', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
      clients[id] = client;
    }
    return { clients: clients as Record<'agt-orch' | 'agt-plain', Client>, calls };
  }
  const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);

  it('is listed for the orchestrator only', async () => {
    const { clients } = await setup();
    expect(await names(clients['agt-orch'])).toEqual(expect.arrayContaining(['thread_search', 'thread_read']));
    const plain = await names(clients['agt-plain']);
    expect(plain).not.toContain('thread_search');
    expect(plain).not.toContain('thread_read');
  });

  it("hands checked input to main with the caller and answers main's result as JSON", async () => {
    const { clients, calls } = await setup();
    const s = await clients['agt-orch'].callTool({ name: 'thread_search', arguments: { words: ' checkout page ', from: '2026-12-16', to: '2026-12-16', last: 20 } });
    expect(JSON.parse(textOf(s))).toEqual({ note: 'past', lines: [] });
    const r = await clients['agt-orch'].callTool({ name: 'thread_read', arguments: { ref: 'agt-1:42', around: 30 } });
    expect(JSON.parse(textOf(r))).toEqual({ note: 'past', lines: [], earlier: false, later: true });
    expect(calls).toEqual([
      { tool: 'search', agentId: 'agt-orch', input: { words: 'checkout page', from: '2026-12-16', to: '2026-12-16', last: 20 } },
      { tool: 'read', agentId: 'agt-orch', input: { ref: 'agt-1:42', around: 30 } },
    ]);
  });

  it('refuses any other agent on the call', async () => {
    const { clients, calls } = await setup();
    for (const [name, args] of [['thread_search', { words: 'checkout' }], ['thread_read', { ref: 'agt-1:42' }]] as const) {
      const r = await clients['agt-plain'].callTool({ name, arguments: args });
      expect(r.isError, name).toBe(true);
      expect(textOf(r)).toMatch(/only for oIDE's orchestrator/);
    }
    expect(calls).toEqual([]);
  });

  it('checks the input before main', async () => {
    const { clients, calls } = await setup();
    const bad: Array<[string, Record<string, unknown>, RegExp]> = [
      ['thread_search', {}, /words/],
      ['thread_search', { words: '  ' }, /words/],
      ['thread_search', { words: 'x', last: 21 }, /last/],
      ['thread_search', { words: 'x', from: 'last week' }, /from: a day/],
      ['thread_search', { words: 'x', from: '2026-12-17', to: '2026-12-16' }, /from is after to/],
      ['thread_search', { words: 'x', agentId: 'agt-1' }, /agentId/],
      ['thread_read', { ref: 'no-seq' }, /ref/],
      ['thread_read', { ref: 'agt-1:42', around: 31 }, /around/],
    ];
    for (const [name, args, why] of bad) {
      const r = await clients['agt-orch'].callTool({ name, arguments: args });
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(textOf(r)).toMatch(/^Invalid input/);
      expect(textOf(r)).toMatch(why);
    }
    expect(calls).toEqual([]);
  });
});
