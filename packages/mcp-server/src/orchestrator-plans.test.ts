import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { PlanUpdateInput } from '@oide/protocol';
import { OideMcpServer } from './server.js';
import type { AgentToolHandlers, OrchestratorPlansBackend } from './types.js';

/** The orchestrator's plans: `plan_update` / `plans_list` are offered to and accepted from the orchestrator only. */
describe('plan_update and plans_list (orchestrator only)', () => {
  const servers: OideMcpServer[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close();
  });

  const handlers: AgentToolHandlers = { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined };
  const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;

  async function setup() {
    const calls: Array<{ tool: string; agentId: string; input?: PlanUpdateInput }> = [];
    const backend: OrchestratorPlansBackend = {
      isOrchestrator: (id) => id === 'agt-orch',
      update: async (ctx, input) => {
        calls.push({ tool: 'update', agentId: ctx.agentId, input });
        return { ok: true, plan: { id: 'plan-1' } };
      },
      listForOrchestrator: async (ctx) => {
        calls.push({ tool: 'list', agentId: ctx.agentId });
        return { activeId: null, plans: [] };
      },
    };
    const server = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-mcp-plans-')), orchestratorPlans: backend });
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
  const plan = { title: 'Todo app', projectId: 'p1', steps: [{ name: 'Write the spec', feature: 'doc', state: 'doing' }], current: 0 };

  it('is listed for the orchestrator only', async () => {
    const { clients } = await setup();
    expect(await names(clients['agt-orch'])).toEqual(expect.arrayContaining(['plan_update', 'plans_list']));
    expect(await names(clients['agt-plain'])).not.toContain('plan_update');
    expect(await names(clients['agt-plain'])).not.toContain('plans_list');
  });

  it("hands checked input to main with the caller and answers main's result as JSON", async () => {
    const { clients, calls } = await setup();
    const u = await clients['agt-orch'].callTool({ name: 'plan_update', arguments: plan });
    expect(JSON.parse(textOf(u))).toEqual({ ok: true, plan: { id: 'plan-1' } });
    const l = await clients['agt-orch'].callTool({ name: 'plans_list', arguments: {} });
    expect(JSON.parse(textOf(l))).toEqual({ activeId: null, plans: [] });
    expect(calls).toEqual([
      { tool: 'update', agentId: 'agt-orch', input: plan },
      { tool: 'list', agentId: 'agt-orch' },
    ]);
  });

  it('refuses invalid input before main, and any other agent on the call', async () => {
    const { clients, calls } = await setup();
    const badState = await clients['agt-orch'].callTool({ name: 'plan_update', arguments: { ...plan, steps: [{ name: 'x', state: 'started' }] } });
    expect(badState.isError).toBe(true);
    expect(textOf(badState)).toMatch(/^Invalid input/);
    const badCurrent = await clients['agt-orch'].callTool({ name: 'plan_update', arguments: { ...plan, current: 3 } });
    expect(textOf(badCurrent)).toMatch(/current/);
    const plain = await clients['agt-plain'].callTool({ name: 'plans_list', arguments: {} });
    expect(plain.isError).toBe(true);
    expect(textOf(plain)).toMatch(/only for oIDE's orchestrator/);
    expect(calls).toEqual([]);
  });
});
