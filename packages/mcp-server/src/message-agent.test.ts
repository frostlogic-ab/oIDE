import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { OideMcpServer } from './server.js';
import type { AgentMessageResult, AgentMessagesBackend, AgentToolHandlers } from './types.js';

const servers: OideMcpServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

const handlers: AgentToolHandlers = { onPermissionRequest: () => {}, onPermissionResolved: () => {}, onReview: () => {} };
const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;

async function connect(url: string, secret: string) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { 'X-Oide-Secret': secret } } }));
  return client;
}

async function setup() {
  const calls: Array<{ from: string; agentId: string; text: string }> = [];
  const messages: AgentMessagesBackend = {
    available: (c) => c.agentId !== 'agent-art',
    send: (c, input): AgentMessageResult => {
      calls.push({ from: c.agentId, ...input });
      if (input.agentId === 'agent-idle') return { ok: true, delivered: 'held', to: { agentId: 'agent-idle', title: 'Idle one' } };
      if (input.agentId === 'agent-2') return { ok: true, delivered: 'now', to: { agentId: 'agent-2', title: 'Retry loop' } };
      return { ok: false, message: 'No agent with that id works in this project: send a note only to an agent id that peers lists.' };
    },
  };
  const server = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-msg-')), messages });
  servers.push(server);
  await server.start();
  const a = await server.registerAgent('agent-1', handlers, {}, { projectId: 'p1' });
  const art = await server.registerAgent('agent-art', handlers, {}, { projectId: 'p1' });
  return { calls, a: await connect(a.url, a.secret), art: await connect(art.url, art.secret) };
}

describe('message_agent tool (ADR 0049 amendment 2026-12-09)', () => {
  it('passes the note to main and says whether it went now or is held; a refusal is an error with main’s sentence', async () => {
    const { a, calls } = await setup();
    const now = await a.callTool({ name: 'message_agent', arguments: { agentId: 'agent-2', text: 'Use barFoo.' } });
    expect(now.isError).toBeFalsy();
    expect(textOf(now)).toMatch(/^Sent to "Retry loop" \(agent-2\); it reads it now\./);
    const held = await a.callTool({ name: 'message_agent', arguments: { agentId: 'agent-idle', text: 'Use barFoo.' } });
    expect(textOf(held)).toMatch(/is not working right now: oIDE holds your note and hands it over with its next message/);
    const refused = await a.callTool({ name: 'message_agent', arguments: { agentId: 'agent-x', text: 'Use barFoo.' } });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toBe('Not sent: No agent with that id works in this project: send a note only to an agent id that peers lists.');
    expect(calls).toEqual([
      { from: 'agent-1', agentId: 'agent-2', text: 'Use barFoo.' },
      { from: 'agent-1', agentId: 'agent-idle', text: 'Use barFoo.' },
      { from: 'agent-1', agentId: 'agent-x', text: 'Use barFoo.' },
    ]);
  });

  it('is offered only where main says so, and refused when called anyway', async () => {
    const { a, art, calls } = await setup();
    expect((await a.listTools()).tools.map((t) => t.name)).toContain('message_agent');
    expect((await art.listTools()).tools.map((t) => t.name)).not.toContain('message_agent');
    const r = await art.callTool({ name: 'message_agent', arguments: { agentId: 'agent-2', text: 'hi' } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/only for an oIDE agent working in its own worktree of a trusted project/);
    expect(calls).toEqual([]);
  });
});
