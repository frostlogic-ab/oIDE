import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CommandListing, IpcResult, OideCommandsInput, OideInvokeInput } from '@oide/protocol';
import { formatInvokeResult } from './orchestrator-commands.js';
import { OideMcpServer } from './server.js';
import type { AgentToolHandlers, OrchestratorCommandsBackend } from './types.js';

/** Parity with the person: `oide_commands` / `oide_invoke` are offered to and accepted from the orchestrator only. */
describe('oide_commands and oide_invoke (orchestrator only)', () => {
  const servers: OideMcpServer[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close();
  });

  const handlers: AgentToolHandlers = { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined };
  const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;

  async function setup(answer: IpcResult<unknown> = { ok: true, value: [{ id: 'agt-1', title: 'Fix it' }] }) {
    const lists: OideCommandsInput[] = [];
    const invokes: OideInvokeInput[] = [];
    const backend: OrchestratorCommandsBackend = {
      isOrchestrator: (id) => id === 'agt-orch',
      list: (_ctx, input): CommandListing => {
        lists.push(input);
        return { areas: [{ area: 'agents', commands: ['agents.list'] }], note: 'n' };
      },
      invoke: async (_ctx, input) => {
        invokes.push(input);
        return answer;
      },
    };
    const server = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-mcp-cmds-')), orchestratorCommands: backend });
    servers.push(server);
    await server.start();
    const clients: Record<string, Client> = {};
    for (const id of ['agt-orch', 'agt-plain']) {
      const reg = await server.registerAgent(id, handlers, {}, { projectId: 'p1' });
      const client = new Client({ name: 'test', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
      clients[id] = client;
    }
    return { clients: clients as Record<'agt-orch' | 'agt-plain', Client>, lists, invokes };
  }
  const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);

  it('are listed for the orchestrator and for no other agent', async () => {
    const { clients } = await setup();
    expect(await names(clients['agt-orch'])).toEqual(expect.arrayContaining(['oide_commands', 'oide_invoke']));
    expect(await names(clients['agt-plain'])).not.toContain('oide_commands');
    expect(await names(clients['agt-plain'])).not.toContain('oide_invoke');
  });

  it('refuse any other agent that calls them, and main is never reached', async () => {
    const { clients, lists, invokes } = await setup();
    for (const name of ['oide_commands', 'oide_invoke']) {
      const r = await clients['agt-plain'].callTool({ name, arguments: { command: 'settings.get' } });
      expect(r.isError, name).toBe(true);
      expect(textOf(r)).toMatch(/only for oIDE's orchestrator/);
    }
    expect(lists).toEqual([]);
    expect(invokes).toEqual([]);
  });

  it('oide_commands passes area and search to main and answers its listing', async () => {
    const { clients, lists } = await setup();
    const r = await clients['agt-orch'].callTool({ name: 'oide_commands', arguments: { area: 'agents', search: 'stop' } });
    expect(JSON.parse(textOf(r))).toMatchObject({ areas: [{ area: 'agents' }] });
    expect(lists).toEqual([{ area: 'agents', search: 'stop' }]);
    const bad = await clients['agt-orch'].callTool({ name: 'oide_commands', arguments: { query: 'x' } });
    expect(bad.isError).toBe(true);
  });

  it("oide_invoke answers the command's output as JSON, and a failure as an error with the router's message", async () => {
    const { clients, invokes } = await setup();
    const r = await clients['agt-orch'].callTool({ name: 'oide_invoke', arguments: { command: 'agents.list' } });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(textOf(r))).toEqual([{ id: 'agt-1', title: 'Fix it' }]);
    expect(invokes).toEqual([{ command: 'agents.list' }]);

    const failing = await setup({ ok: false, error: { code: 'invalid_input', message: 'Invalid input for settings.update: patch: Invalid input' } });
    const f = await failing.clients['agt-orch'].callTool({ name: 'oide_invoke', arguments: { command: 'settings.update', input: { patch: 'x' } } });
    expect(f.isError).toBe(true);
    expect(JSON.parse(textOf(f))).toEqual({ ok: false, error: { code: 'invalid_input', message: 'Invalid input for settings.update: patch: Invalid input' } });
    expect(failing.invokes).toEqual([{ command: 'settings.update', input: { patch: 'x' } }]);
  });

  it('cuts a very long output, saying so', () => {
    const out = formatInvokeResult({ ok: true, value: 'x'.repeat(50) }, 20);
    expect(JSON.parse(out.text)).toMatchObject({ truncated: true, characters: 52, start: `"${'x'.repeat(19)}` });
    expect(formatInvokeResult({ ok: true, value: undefined }).text).toBe('null');
  });
});
