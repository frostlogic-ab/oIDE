import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { UiOpenInput, UiOpenResult } from '@oide/protocol';
import { OideMcpServer } from './server.js';
import type { AgentToolHandlers, OrchestratorBackend } from './types.js';

/** `ui_open` (ADR 0059): offered to and accepted from the orchestrator agent only; main checks the ids. */
describe('ui_open (orchestrator only)', () => {
  const servers: OideMcpServer[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close();
  });

  const handlers: AgentToolHandlers = { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined };
  const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;

  async function setup(opts: { backend?: boolean } = {}) {
    const calls: Array<{ agentId: string; input: UiOpenInput }> = [];
    const modes: string[] = [];
    const orchestrator: OrchestratorBackend = {
      isOrchestrator: (id) => id === 'agt-orch',
      setPresentation: (_ctx, mode) => void modes.push(mode),
      uiOpen: (ctx, input): UiOpenResult => {
        calls.push({ agentId: ctx.agentId, input });
        return input.target === 'agent' && input.id === 'agt-gone' ? { ok: false, reason: 'No agent with that id is on the Wall.' } : { ok: true };
      },
    };
    const server = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-mcp-ui-')), ...(opts.backend !== false ? { orchestrator } : {}) });
    servers.push(server);
    await server.start();
    const clients: Record<string, Client> = {};
    for (const id of ['agt-orch', 'agt-plain']) {
      const reg = await server.registerAgent(id, handlers, {}, { projectId: 'p1' });
      const client = new Client({ name: 'test', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
      clients[id] = client;
    }
    return { clients: clients as Record<'agt-orch' | 'agt-plain', Client>, calls, modes };
  }
  const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);

  it('is listed for the orchestrator and for no other agent', async () => {
    const { clients } = await setup();
    expect(await names(clients['agt-orch'])).toContain('ui_open');
    expect(await names(clients['agt-plain'])).not.toContain('ui_open');
    // Without the backend (web mode, tests) nobody gets it.
    const none = await setup({ backend: false });
    expect(await names(none.clients['agt-orch'])).not.toContain('ui_open');
  });

  it('hands each target to main with the caller and answers { ok: true }', async () => {
    const { clients, calls } = await setup();
    const inputs: UiOpenInput[] = [
      { target: 'screen', id: 'wall' },
      { target: 'artifact', id: 'art-1' },
      { target: 'card', id: 'c_1', boardId: 'art-b' },
      { target: 'agent', id: 'agt-1' },
      { target: 'settings', section: 'projects', anchor: 'checks', projectId: 'p1' },
      { target: 'autopilot', node: 'review', range: '30d' },
      { target: 'autopilot', runId: 'agt-run', projectId: 'p1' },
      { target: 'readiness', id: 'art-b' },
    ];
    for (const input of inputs) {
      const res = await clients['agt-orch'].callTool({ name: 'ui_open', arguments: input });
      expect(res.isError, input.target).toBeFalsy();
      expect(JSON.parse(textOf(res))).toEqual({ ok: true });
    }
    expect(calls).toEqual(inputs.map((input) => ({ agentId: 'agt-orch', input })));
  });

  it("passes main's refusal on with its reason", async () => {
    const { clients } = await setup();
    const res = await clients['agt-orch'].callTool({ name: 'ui_open', arguments: { target: 'agent', id: 'agt-gone' } });
    expect(res.isError).toBe(true);
    expect(JSON.parse(textOf(res))).toEqual({ ok: false, reason: 'No agent with that id is on the Wall.' });
  });

  it('refuses invalid input before main: an unknown screen, a card without its board, a field of another target', async () => {
    const { clients, calls } = await setup();
    for (const args of [{ target: 'screen', id: 'nowhere' }, { target: 'card', id: 'c_1' }, { target: 'artifact', id: 'art-1', section: 'cli' }, { target: 'settings', section: 'secret-tab' }, { target: 'window' }, { target: 'autopilot', node: 'deploy' }, { target: 'autopilot', range: '90d' }, { target: 'autopilot', id: 'review' }]) {
      const res = await clients['agt-orch'].callTool({ name: 'ui_open', arguments: args });
      expect(res.isError, JSON.stringify(args)).toBe(true);
      const out = JSON.parse(textOf(res)) as { ok: boolean; reason: string };
      expect(out.ok).toBe(false);
      expect(out.reason).toMatch(/^Invalid input/);
    }
    expect(calls).toEqual([]);
  });

  it('refuses a non-orchestrator agent on the call, before main', async () => {
    const { clients, calls } = await setup();
    const res = await clients['agt-plain'].callTool({ name: 'ui_open', arguments: { target: 'screen', id: 'wall' } });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/only for oIDE's orchestrator/);
    expect(calls).toEqual([]);
  });

  it('refuses a non-orchestrator agent the Autopilot screen too', async () => {
    const { clients, calls } = await setup();
    const res = await clients['agt-plain'].callTool({ name: 'ui_open', arguments: { target: 'autopilot', node: 'review' } });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/only for oIDE's orchestrator/);
    expect(calls).toEqual([]);
  });

  it('describes the autopilot target and its fields in the tool schema', async () => {
    const { clients } = await setup();
    const tool = (await clients['agt-orch'].listTools()).tools.find((t) => t.name === 'ui_open')!;
    const props = tool.inputSchema.properties as Record<string, { enum?: string[] }>;
    expect(props.target!.enum).toContain('autopilot');
    expect(props.target!.enum).toContain('readiness');
    expect(props.node!.enum).toContain('review');
    expect(props.edge!.enum).toEqual(['checks-build', 'review-build']);
    expect(props.range!.enum).toEqual(['7d', '30d', '1y']);
    expect(props.tab!.enum).toEqual(['overview', 'runs']);
  });

  it('hands the per-call mode ("show me" / "in the background") to main', async () => {
    const { clients, calls } = await setup();
    const res = await clients['agt-orch'].callTool({ name: 'ui_open', arguments: { target: 'screen', id: 'wall', mode: 'background' } });
    expect(res.isError).toBeFalsy();
    expect(calls).toEqual([{ agentId: 'agt-orch', input: { target: 'screen', id: 'wall', mode: 'background' } }]);
  });

  it('set_presentation: listed for the orchestrator only, sets the mode in main, refuses anything but drive or background', async () => {
    const { clients, modes } = await setup();
    expect(await names(clients['agt-orch'])).toContain('set_presentation');
    expect(await names(clients['agt-plain'])).not.toContain('set_presentation');
    const ok = await clients['agt-orch'].callTool({ name: 'set_presentation', arguments: { mode: 'background' } });
    expect(JSON.parse(textOf(ok))).toEqual({ ok: true, mode: 'background' });
    expect((await clients['agt-orch'].callTool({ name: 'set_presentation', arguments: { mode: 'loud' } })).isError).toBe(true);
    expect((await clients['agt-plain'].callTool({ name: 'set_presentation', arguments: { mode: 'drive' } })).isError).toBe(true);
    expect(modes).toEqual(['background']);
  });
});
