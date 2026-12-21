import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SAY_MAX } from '@oide/protocol';
import { OideMcpServer } from './server.js';
import type { AgentToolHandlers, OrchestratorBackend } from './types.js';

/** `say` (voice out, ADR 0061): a short spoken line, offered to and accepted from the orchestrator agent only. */
describe('say (orchestrator only)', () => {
  const servers: OideMcpServer[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close();
  });

  const handlers: AgentToolHandlers = { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined };
  const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;

  async function setup(opts: { say?: boolean } = {}) {
    const lines: string[] = [];
    const orchestrator: OrchestratorBackend = {
      isOrchestrator: (id) => id === 'agt-orch',
      uiOpen: () => ({ ok: true }),
      ...(opts.say !== false
        ? {
            say: async (_ctx, input) => {
              lines.push(input.text);
              return input.text.startsWith('No voice') ? { spoken: false, reason: 'no-voice' } : { spoken: true };
            },
          }
        : {}),
    };
    const server = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-mcp-say-')), orchestrator });
    servers.push(server);
    await server.start();
    const clients: Record<string, Client> = {};
    for (const id of ['agt-orch', 'agt-plain']) {
      const reg = await server.registerAgent(id, handlers, {}, { projectId: 'p1' });
      const client = new Client({ name: 'test', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
      clients[id] = client;
    }
    return { clients: clients as Record<'agt-orch' | 'agt-plain', Client>, lines };
  }
  const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);

  it('is listed for the orchestrator only, and only when main can speak', async () => {
    const { clients } = await setup();
    expect(await names(clients['agt-orch'])).toContain('say');
    expect(await names(clients['agt-plain'])).not.toContain('say');
    const none = await setup({ say: false });
    expect(await names(none.clients['agt-orch'])).not.toContain('say');
  });

  it('hands each line to main in the order it was said, and answers whether it is spoken', async () => {
    const { clients, lines } = await setup();
    for (const text of ['Creating the design now.', 'Starting its agent.', 'No voice picked.']) {
      const res = await clients['agt-orch'].callTool({ name: 'say', arguments: { text } });
      expect(res.isError).toBeFalsy();
    }
    expect(lines).toEqual(['Creating the design now.', 'Starting its agent.', 'No voice picked.']);
    const last = await clients['agt-orch'].callTool({ name: 'say', arguments: { text: 'No voice again.' } });
    expect(JSON.parse(textOf(last))).toEqual({ spoken: false, reason: 'no-voice' });
  });

  it('refuses other agents and invalid input before main', async () => {
    const { clients, lines } = await setup();
    const other = await clients['agt-plain'].callTool({ name: 'say', arguments: { text: 'Hi.' } });
    expect(other.isError).toBe(true);
    expect(textOf(other)).toMatch(/only for oIDE's orchestrator/);
    for (const args of [{}, { text: '' }, { text: 'x'.repeat(SAY_MAX + 1) }, { text: 'Hi.', voice: 'af_heart' }]) {
      const res = await clients['agt-orch'].callTool({ name: 'say', arguments: args });
      expect(res.isError, JSON.stringify(args).slice(0, 40)).toBe(true);
    }
    expect(lines).toEqual([]);
  });
});
