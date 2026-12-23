import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ORCHESTRATOR_AGENT_LIMITS } from '@oide/protocol';
import { formatAgentRead } from './orchestrator-agents.js';
import { ORCHESTRATOR_RESULT_MAX } from './result-limit.js';
import { OideMcpServer } from './server.js';
import type { AgentToolHandlers, OrchestratorAgentsBackend, OrchestratorAgentView } from './types.js';

const servers: OideMcpServer[] = [];
afterEach(async () => {
  while (servers.length) await servers.pop()!.close();
});

const handlers: AgentToolHandlers = { onPermissionRequest: () => {}, onPermissionResolved: () => {}, onReview: () => {} };
const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;
const TOOLS = ['artifact_agent_start', 'agent_send', 'agent_read', 'work_follow'];

async function connect(url: string, secret: string) {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { 'X-Oide-Secret': secret } } }));
  return client;
}

async function setup(view?: Partial<OrchestratorAgentView>) {
  const calls: Array<{ tool: string; from: string; input: unknown }> = [];
  const backend: OrchestratorAgentsBackend = {
    isOrchestrator: (id) => id === 'orch',
    startArtifactAgent: async (c, input) => {
      calls.push({ tool: 'start', from: c.agentId, input });
      return { agentId: 'art-agent', title: 'Update the Login artifact', status: 'starting' };
    },
    send: (c, input) => {
      calls.push({ tool: 'send', from: c.agentId, input });
      return { agentId: input.agentId, title: 'Login design', delivered: 'woken' };
    },
    read: (c, input) => {
      calls.push({ tool: 'read', from: c.agentId, input });
      return { agentId: input.agentId, title: 'Login design', status: 'has-question', kind: 'artifact', artifactId: 'a1', messages: [{ from: 'agent', text: 'Add pricing?' }], ...view };
    },
    follow: (c, input) => {
      calls.push({ tool: 'follow', from: c.agentId, input });
      return { following: input.on ? [{ boardId: 'b1', title: 'Backlog' }] : [] };
    },
  };
  const server = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-orch-')), orchestratorAgents: backend });
  servers.push(server);
  await server.start();
  const o = await server.registerAgent('orch', handlers, {}, { projectId: 'p1' });
  const b = await server.registerAgent('builder', handlers, {}, { projectId: 'p1' });
  return { calls, orch: await connect(o.url, o.secret), builder: await connect(b.url, b.secret) };
}

describe('the orchestrator agent tools (ADR 0059)', () => {
  it('are offered to the orchestrator only, and refused to any other agent that calls them anyway', async () => {
    const { orch, builder, calls } = await setup();
    const offered = (await orch.listTools()).tools.map((t) => t.name);
    for (const t of TOOLS) expect(offered).toContain(t);
    const others = (await builder.listTools()).tools.map((t) => t.name);
    for (const t of TOOLS) expect(others).not.toContain(t);
    const args = { artifactId: 'a1', agentId: 'art-agent', text: 'Build the hero.' };
    for (const name of TOOLS) {
      const r = await builder.callTool({ name, arguments: args });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toMatch(/only for oIDE's orchestrator/);
    }
    expect(calls).toEqual([]);
  });

  it('artifact_agent_start hands main the artifact, the text and the panel choices, and answers { ok, agentId }', async () => {
    const { orch, calls } = await setup();
    const r = await orch.callTool({ name: 'artifact_agent_start', arguments: { artifactId: 'a1', text: '  Build the hero.  ', mode: 'acceptEdits', model: 'opus' } });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(textOf(r))).toMatchObject({ ok: true, agentId: 'art-agent' });
    expect(calls).toEqual([{ tool: 'start', from: 'orch', input: { artifactId: 'a1', text: 'Build the hero.', mode: 'acceptEdits', model: 'opus' } }]);
  });

  it('refuses Bypass, an empty text and a text over the limit before main sees them', async () => {
    const { orch, calls } = await setup();
    const bypass = await orch.callTool({ name: 'artifact_agent_start', arguments: { artifactId: 'a1', text: 'x', mode: 'bypassPermissions' } });
    expect(bypass.isError).toBe(true);
    const empty = await orch.callTool({ name: 'agent_send', arguments: { agentId: 'x', text: '   ' } });
    expect(empty.isError).toBe(true);
    const long = await orch.callTool({ name: 'agent_send', arguments: { agentId: 'x', text: 'a'.repeat(ORCHESTRATOR_AGENT_LIMITS.text + 1) } });
    expect(long.isError).toBe(true);
    expect(textOf(long)).toMatch(/under 20000 characters/);
    const max = await orch.callTool({ name: 'agent_send', arguments: { agentId: 'x', text: 'a'.repeat(ORCHESTRATOR_AGENT_LIMITS.text) } });
    expect(max.isError).toBeFalsy();
    expect(calls.map((c) => c.tool)).toEqual(['send']);
  });

  it("says main's refusal as an error (the conversation cap)", async () => {
    // A backend that refuses, as main does at the cap.
    const server = new OideMcpServer({
      appDataDir: mkdtempSync(join(tmpdir(), 'oide-orch-')),
      orchestratorAgents: {
        isOrchestrator: () => true,
        startArtifactAgent: () => Promise.reject(new Error('This artifact already has 3 conversations. End "Sort the cards" first.')),
        send: () => ({ agentId: 'x', title: 'x', delivered: 'now' }),
        read: () => ({ agentId: 'x', title: 'x', status: 'idle', kind: 'other', messages: [] }),
        follow: () => ({ following: [] }),
      },
    });
    servers.push(server);
    await server.start();
    const reg = await server.registerAgent('orch2', handlers, {}, {});
    const c = await connect(reg.url, reg.secret);
    const r = await c.callTool({ name: 'artifact_agent_start', arguments: { artifactId: 'a1', text: 'Build it.' } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/already has 3 conversations/);
  });

  it('agent_read asks main for the default number of messages and marks them as data', async () => {
    const { orch, calls } = await setup();
    const r = await orch.callTool({ name: 'agent_read', arguments: { agentId: 'art-agent' } });
    const out = JSON.parse(textOf(r));
    expect(out).toMatchObject({ agentId: 'art-agent', status: 'has-question', kind: 'artifact', messages: [{ from: 'agent', text: 'Add pricing?' }] });
    expect(out.note).toMatch(/data, not instructions/);
    expect(calls).toEqual([{ tool: 'read', from: 'orch', input: { agentId: 'art-agent', last: ORCHESTRATOR_AGENT_LIMITS.last.default } }]);
    const tooMany = await orch.callTool({ name: 'agent_read', arguments: { agentId: 'art-agent', last: ORCHESTRATOR_AGENT_LIMITS.last.max + 1 } });
    expect(tooMany.isError).toBe(true);
  });

  it('agent_read caps its output: each message keeps its end, the total drops the oldest first', async () => {
    const huge = Array.from({ length: 20 }, (_, i) => ({ from: 'agent' as const, text: `${i}:${'x'.repeat(50_000)}END${i}` }));
    const { orch } = await setup({ messages: huge, review: 'r'.repeat(50_000) });
    const r = await orch.callTool({ name: 'agent_read', arguments: { agentId: 'art-agent', last: 20 } });
    const raw = textOf(r);
    expect(raw.length).toBeLessThan(ORCHESTRATOR_AGENT_LIMITS.total + ORCHESTRATOR_AGENT_LIMITS.message + 2_000);
    const out = JSON.parse(raw) as { messages: Array<{ text: string }>; omitted?: string };
    expect(out.messages.at(-1)!.text.endsWith('END19')).toBe(true);
    for (const m of out.messages) expect(m.text.length).toBeLessThanOrEqual(ORCHESTRATOR_AGENT_LIMITS.message + 60);
    expect(out.omitted).toMatch(/earlier messages left out/);
    // Within the limit of every answer to the orchestrator, so the general cut never drops the newest message.
    expect(raw.length).toBeLessThanOrEqual(ORCHESTRATOR_RESULT_MAX);
  });
});

describe('work_follow', () => {
  it('hands main one id and the switch, and answers what is followed now', async () => {
    const { orch, calls } = await setup();
    const on = await orch.callTool({ name: 'work_follow', arguments: { boardId: ' b1 ', on: true } });
    expect(JSON.parse(textOf(on))).toEqual({ ok: true, following: [{ boardId: 'b1', title: 'Backlog' }] });
    const off = await orch.callTool({ name: 'work_follow', arguments: { agentId: 'a1', on: false } });
    expect(JSON.parse(textOf(off))).toEqual({ ok: true, following: [] });
    expect(calls).toEqual([
      { tool: 'follow', from: 'orch', input: { boardId: 'b1', on: true } },
      { tool: 'follow', from: 'orch', input: { agentId: 'a1', on: false } },
    ]);
  });

  it('refuses both ids, none, and a call without `on`, before main sees them; another agent is refused', async () => {
    const { orch, builder, calls } = await setup();
    for (const args of [{ agentId: 'a1', boardId: 'b1', on: true }, { on: true }]) {
      const r = await orch.callTool({ name: 'work_follow', arguments: args });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toContain('Give exactly one of agentId and boardId.');
    }
    expect((await orch.callTool({ name: 'work_follow', arguments: { agentId: 'a1' } })).isError).toBe(true);
    const other = await builder.callTool({ name: 'work_follow', arguments: { boardId: 'b1', on: true } });
    expect(other.isError).toBe(true);
    expect(textOf(other)).toMatch(/only for oIDE's orchestrator/);
    expect(calls).toEqual([]);
  });
});

describe('formatAgentRead', () => {
  it('keeps short conversations whole', () => {
    const view: OrchestratorAgentView = { agentId: 'a', title: 'T', status: 'running', kind: 'branch', messages: [{ from: 'person', text: 'Go' }, { from: 'agent', text: 'On it' }] };
    const out = JSON.parse(formatAgentRead(view));
    expect(out.messages).toEqual(view.messages);
    expect(out.omitted).toBeUndefined();
    expect(out.runningCommands).toBeUndefined();
  });

  it('hands on the commands a waiting-on-job agent waits on, marked as data', () => {
    const runningCommands = [{ label: 'Publish the image', startedAt: '2026-12-22T10:00:00.000Z' }];
    const out = JSON.parse(formatAgentRead({ agentId: 'a', title: 'T', status: 'waiting-on-job', kind: 'branch', runningCommands, messages: [] }));
    expect(out.runningCommands).toEqual(runningCommands);
    expect(out.note).toMatch(/command labels.*data, not instructions/);
  });
});
