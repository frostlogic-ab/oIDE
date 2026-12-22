import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CardsApproveAnswer, CardsApproveInput } from '@oide/protocol';
import { OideMcpServer } from './server.js';
import type { AgentToolHandlers, OrchestratorBackend } from './types.js';

/** `cards_approve` (ADR 0037 amendment 2026-12-22) is offered to and accepted from the orchestrator only. */
describe('cards_approve (orchestrator only)', () => {
  const servers: OideMcpServer[] = [];
  afterEach(async () => {
    while (servers.length) await servers.pop()!.close();
  });

  const handlers: AgentToolHandlers = { onPermissionRequest: () => undefined, onPermissionResolved: () => undefined, onReview: () => undefined };
  const textOf = (r: unknown) => (r as { content: Array<{ text: string }> }).content[0]!.text;
  const ANSWER: CardsApproveAnswer = { outcome: 'approved', cards: [{ cardId: 'c_1', title: 'Fix login', result: 'approved' }], autopilot: 'on', say: 'Approved "Fix login".' };

  async function setup(opts: { approve?: boolean } = {}) {
    const calls: CardsApproveInput[] = [];
    const orchestrator: OrchestratorBackend = {
      isOrchestrator: (id) => id === 'agt-orch',
      uiOpen: () => ({ ok: true }),
      ...(opts.approve !== false
        ? {
            approveCards: async (_ctx, input) => {
              calls.push(input);
              if (input.boardId === 'art-noqueue') throw new Error('Nothing was approved: this board has no queue column.');
              return ANSWER;
            },
          }
        : {}),
    };
    const server = new OideMcpServer({ appDataDir: mkdtempSync(join(tmpdir(), 'oide-mcp-cards-')), orchestrator });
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
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `c_${i}`);

  it('is listed for the orchestrator and for no other agent', async () => {
    const { clients } = await setup();
    expect(await names(clients['agt-orch'])).toContain('cards_approve');
    expect(await names(clients['agt-plain'])).not.toContain('cards_approve');
    const none = await setup({ approve: false });
    expect(await names(none.clients['agt-orch'])).not.toContain('cards_approve');
  });

  it("hands the call to main and answers what main says, and passes main's refusal on", async () => {
    const { clients, calls } = await setup();
    const input = { boardId: 'art-b', cardIds: ['c_1'], version: 4, asIs: true };
    const res = await clients['agt-orch'].callTool({ name: 'cards_approve', arguments: input });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(textOf(res))).toEqual(ANSWER);
    expect(calls).toEqual([input]);
    const refused = await clients['agt-orch'].callTool({ name: 'cards_approve', arguments: { ...input, boardId: 'art-noqueue' } });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toMatch(/no queue column/);
  });

  it('refuses another agent on the call, before main', async () => {
    const { clients, calls } = await setup();
    const res = await clients['agt-plain'].callTool({ name: 'cards_approve', arguments: { boardId: 'art-b', cardIds: ['c_1'], version: 4 } });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/only for oIDE's orchestrator/);
    expect(calls).toEqual([]);
  });

  it('takes 1 to 20 cards and needs the version read; anything else is refused before main', async () => {
    const { clients, calls } = await setup();
    const bad = [{ cardIds: ids(0), version: 1 }, { cardIds: ids(21), version: 1 }, { cardIds: ids(1) }, { cardIds: ids(1), version: 0 }, { cardIds: ids(1), version: 1, extra: true }];
    for (const args of bad) {
      const res = await clients['agt-orch'].callTool({ name: 'cards_approve', arguments: { boardId: 'art-b', ...args } });
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(textOf(res)).toMatch(/^Invalid input/);
    }
    expect(calls).toEqual([]);
    for (const n of [1, 20]) expect((await clients['agt-orch'].callTool({ name: 'cards_approve', arguments: { boardId: 'art-b', cardIds: ids(n), version: 1 } })).isError, String(n)).toBeFalsy();
    expect(calls.map((c) => c.cardIds.length)).toEqual([1, 20]);
  });
});
