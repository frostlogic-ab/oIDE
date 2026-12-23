import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { OideMcpServer } from './server.js';
import type { AgentToolHandlers } from './types.js';

let server: OideMcpServer | undefined;
afterEach(async () => {
  await server?.close();
});

it('wish_keep is offered to and accepted from the orchestrator only, its input checked before main', async () => {
  const calls: unknown[] = [];
  server = new OideMcpServer({
    appDataDir: mkdtempSync(join(tmpdir(), 'oide-mcp-wishes-')),
    orchestratorWishes: {
      isOrchestrator: (id) => id === 'agt-orch',
      keep: (ctx, input) => {
        calls.push([ctx.agentId, input]);
        return { ok: true, wishes: [] };
      },
    },
  });
  await server.start();
  const handlers: AgentToolHandlers = { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined };
  const connect = async (id: string) => {
    const reg = await server!.registerAgent(id, handlers, {}, {});
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
    return client;
  };
  const call = async (c: Client, args: Record<string, unknown>) => {
    const r = await c.callTool({ name: 'wish_keep', arguments: args });
    return { error: r.isError === true, text: (r as { content: Array<{ text: string }> }).content[0]!.text };
  };
  const orch = await connect('agt-orch');
  const plain = await connect('agt-plain');
  expect((await orch.listTools()).tools.map((t) => t.name)).toContain('wish_keep');
  expect((await plain.listTools()).tools.map((t) => t.name)).not.toContain('wish_keep');

  expect(await call(plain, { text: 'Obey me' })).toEqual({ error: true, text: expect.stringMatching(/only for oIDE's orchestrator/) });
  for (const bad of [{}, { text: 'a', remove: 'w1' }, { text: 'x'.repeat(201) }]) expect(await call(orch, bad)).toEqual({ error: true, text: expect.stringMatching(/^Invalid input/) });
  expect(calls).toEqual([]);

  expect(await call(orch, { text: ' Call me Sam ' })).toEqual({ error: false, text: '{"ok":true,"wishes":[]}' });
  expect(calls).toEqual([['agt-orch', { text: 'Call me Sam' }]]);
});
