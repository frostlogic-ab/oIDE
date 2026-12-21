import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { PROMPT_OUTCOME_LINES, type ListedPrompt, type PromptAnswerInput } from '@oide/protocol';
import { OideMcpServer } from './server.js';
import type { AgentToolHandlers, OrchestratorBackend } from './types.js';

/** Voice approvals: `prompts_list` / `prompt_answer` are offered to and accepted from the orchestrator only. */
describe('prompts_list and prompt_answer (orchestrator only)', () => {
  const servers: OideMcpServer[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close();
  });

  const handlers: AgentToolHandlers = { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined };
  const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;
  const listed: ListedPrompt = { requestId: 'perm-1', agentId: 'agt-2', agent: 'Fix the login', kind: 'permission', summary: 'Run npm test', toolName: 'Bash', suggestedRule: 'Bash(npm test)', waitingMs: 1200 };

  async function setup(opts: { prompts?: boolean } = {}) {
    const answers: PromptAnswerInput[] = [];
    const orchestrator: OrchestratorBackend = {
      isOrchestrator: (id) => id === 'agt-orch',
      uiOpen: () => ({ ok: true }),
      ...(opts.prompts !== false
        ? {
            listPrompts: () => [listed],
            answerPrompt: async (_ctx, input) => {
              answers.push(input);
              if (input.requestId === 'perm-unknown') throw new Error('No pending prompt has the id perm-unknown.');
              return { outcome: input.decision === 'deny' ? 'denied' : 'cancelled' };
            },
          }
        : {}),
    };
    const server = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-mcp-prompts-')), orchestrator });
    servers.push(server);
    await server.start();
    const clients: Record<string, Client> = {};
    for (const id of ['agt-orch', 'agt-plain']) {
      const reg = await server.registerAgent(id, handlers, {}, { projectId: 'p1' });
      const client = new Client({ name: 'test', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
      clients[id] = client;
    }
    return { clients: clients as Record<'agt-orch' | 'agt-plain', Client>, answers };
  }
  const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);

  it('are listed for the orchestrator and for no other agent', async () => {
    const { clients } = await setup();
    expect(await names(clients['agt-orch'])).toEqual(expect.arrayContaining(['prompts_list', 'prompt_answer']));
    expect(await names(clients['agt-plain'])).not.toContain('prompts_list');
    expect(await names(clients['agt-plain'])).not.toContain('prompt_answer');
    const none = await setup({ prompts: false });
    expect(await names(none.clients['agt-orch'])).not.toContain('prompt_answer');
  });

  it('list the pending prompts and hand each answer to main, with the line to say', async () => {
    const { clients, answers } = await setup();
    expect(JSON.parse(textOf(await clients['agt-orch'].callTool({ name: 'prompts_list', arguments: {} })))).toEqual({ prompts: [listed] });
    const res = await clients['agt-orch'].callTool({ name: 'prompt_answer', arguments: { requestId: 'perm-1', decision: 'allow' } });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(textOf(res))).toEqual({ outcome: 'cancelled', say: PROMPT_OUTCOME_LINES.cancelled });
    const deny = await clients['agt-orch'].callTool({ name: 'prompt_answer', arguments: { requestId: 'perm-1', decision: 'deny' } });
    expect(JSON.parse(textOf(deny))).toEqual({ outcome: 'denied', say: PROMPT_OUTCOME_LINES.denied });
    expect(answers).toEqual([
      { requestId: 'perm-1', decision: 'allow' },
      { requestId: 'perm-1', decision: 'deny' },
    ]);
  });

  it("refuses bad input before main, and passes main's refusal on", async () => {
    const { clients, answers } = await setup();
    for (const args of [{ requestId: 'perm-1', decision: 'yes' }, { decision: 'allow' }, { requestId: 'perm-1', decision: 'allow', extra: 1 }]) {
      const res = await clients['agt-orch'].callTool({ name: 'prompt_answer', arguments: args });
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(textOf(res)).toMatch(/^Invalid input/);
    }
    expect(answers).toEqual([]);
    const res = await clients['agt-orch'].callTool({ name: 'prompt_answer', arguments: { requestId: 'perm-unknown', decision: 'deny' } });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/No pending prompt/);
  });

  it('refuses another agent on the call, before main', async () => {
    const { clients, answers } = await setup();
    for (const name of ['prompts_list', 'prompt_answer']) {
      const res = await clients['agt-plain'].callTool({ name, arguments: { requestId: 'perm-1', decision: 'allow' } });
      expect(res.isError, name).toBe(true);
      expect(textOf(res)).toMatch(/only for oIDE's orchestrator/);
    }
    expect(answers).toEqual([]);
  });
});
