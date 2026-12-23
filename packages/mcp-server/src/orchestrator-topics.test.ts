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

it('topic_set is offered to and accepted from the orchestrator only, its input checked before main', async () => {
  const calls: unknown[] = [];
  server = new OideMcpServer({
    appDataDir: mkdtempSync(join(tmpdir(), 'oide-mcp-topics-')),
    orchestratorTopics: {
      isOrchestrator: (id) => id === 'agt-orch',
      set: (ctx, input) => {
        calls.push([ctx.agentId, input]);
        return { ok: true, topic: { id: 't1', title: input.title } };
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
    const r = await c.callTool({ name: 'topic_set', arguments: args });
    return { error: r.isError === true, text: (r as { content: Array<{ text: string }> }).content[0]!.text };
  };
  const orch = await connect('agt-orch');
  const plain = await connect('agt-plain');
  expect((await orch.listTools()).tools.map((t) => t.name)).toContain('topic_set');
  expect((await plain.listTools()).tools.map((t) => t.name)).not.toContain('topic_set');

  expect(await call(plain, { title: 'Checkout page' })).toEqual({ error: true, text: "topic_set is only for oIDE's orchestrator." });
  for (const bad of [{}, { title: ' ' }, { title: 'a', returnTo: 'the login one' }, { title: 'a', agentId: 'x' }]) expect(await call(orch, bad)).toEqual({ error: true, text: expect.stringMatching(/^Invalid input/) });
  expect(calls).toEqual([]);

  expect(await call(orch, { title: ' Checkout\n page ', returnTo: 't1' })).toEqual({ error: false, text: '{"ok":true,"topic":{"id":"t1","title":"Checkout page"}}' });
  expect(await call(orch, { title: 'x'.repeat(90) })).toMatchObject({ error: false });
  expect(calls).toEqual([
    ['agt-orch', { title: 'Checkout page', returnTo: 't1' }],
    ['agt-orch', { title: `${'x'.repeat(79)}…` }],
  ]);
});
