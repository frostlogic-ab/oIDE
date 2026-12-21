import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { OideGuideInput, ProjectStatusInput } from '@oide/protocol';
import { OideMcpServer } from './server.js';
import type { AgentToolHandlers, OrchestratorGuideBackend } from './types.js';

/** The orchestrator's knowledge: `oide_guide` / `project_status` are offered to and accepted from the orchestrator only. */
describe('oide_guide and project_status (orchestrator only)', () => {
  const servers: OideMcpServer[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close();
  });

  const handlers: AgentToolHandlers = { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined };
  const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;

  async function setup(opts: { backend?: boolean } = {}) {
    const calls: Array<{ tool: string; agentId: string; input: OideGuideInput | ProjectStatusInput }> = [];
    const backend: OrchestratorGuideBackend = {
      isOrchestrator: (id) => id === 'agt-orch',
      guide: (ctx, input) => {
        calls.push({ tool: 'guide', agentId: ctx.agentId, input });
        return { features: [{ id: 'design', title: 'Designs', summary: 's' }] };
      },
      projectStatus: async (ctx, input) => {
        calls.push({ tool: 'status', agentId: ctx.agentId, input });
        return { projects: [{ id: 'p1', name: 'oide' }], note: 'n' };
      },
    };
    const server = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-mcp-guide-')), ...(opts.backend !== false ? { orchestratorGuide: backend } : {}) });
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

  it('is listed for the orchestrator only, and for nobody without the backend', async () => {
    const { clients } = await setup();
    expect(await names(clients['agt-orch'])).toEqual(expect.arrayContaining(['oide_guide', 'project_status']));
    expect(await names(clients['agt-plain'])).not.toContain('oide_guide');
    expect(await names(clients['agt-plain'])).not.toContain('project_status');
    const none = await setup({ backend: false });
    expect(await names(none.clients['agt-orch'])).not.toContain('oide_guide');
  });

  it("hands the input to main with the caller and answers main's result as JSON", async () => {
    const { clients, calls } = await setup();
    const g = await clients['agt-orch'].callTool({ name: 'oide_guide', arguments: { search: 'gate' } });
    expect(g.isError).toBeFalsy();
    expect(JSON.parse(textOf(g))).toEqual({ features: [{ id: 'design', title: 'Designs', summary: 's' }] });
    const s = await clients['agt-orch'].callTool({ name: 'project_status', arguments: { projectId: 'p1' } });
    expect(JSON.parse(textOf(s))).toEqual({ projects: [{ id: 'p1', name: 'oide' }], note: 'n' });
    expect(calls).toEqual([
      { tool: 'guide', agentId: 'agt-orch', input: { search: 'gate' } },
      { tool: 'status', agentId: 'agt-orch', input: { projectId: 'p1' } },
    ]);
  });

  it('refuses invalid input before main, and any other agent on the call', async () => {
    const { clients, calls } = await setup();
    const both = await clients['agt-orch'].callTool({ name: 'oide_guide', arguments: { feature: 'design', search: 'gate' } });
    expect(both.isError).toBe(true);
    expect(textOf(both)).toMatch(/^Invalid input/);
    const extra = await clients['agt-orch'].callTool({ name: 'project_status', arguments: { path: 'C:/' } });
    expect(extra.isError).toBe(true);
    const plain = await clients['agt-plain'].callTool({ name: 'project_status', arguments: {} });
    expect(plain.isError).toBe(true);
    expect(textOf(plain)).toMatch(/only for oIDE's orchestrator/);
    expect(calls).toEqual([]);
  });
});
