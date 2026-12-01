import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AgentSummary } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from '../integration/harness.js';

/**
 * Reviewer agents are read-only (ADR 0034): through oIDE's real MCP server and main's backends, a
 * reviewer is offered only its two tools, and cannot write artifacts or boards, create artifacts,
 * submit for review or start agents, even by calling a tool it was not offered.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };
const live = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);

describe('reviewer agents are read-only (ADR 0034)', () => {
  it('a reviewer cannot write artifacts or boards, create artifacts, submit for review or start agents', async () => {
    const h = await startHarness({ confirm: 'accept' });
    open.push(h);
    dirs.push(h.userData);
    const repo = makeRepo();
    dirs.push(repo);
    h.allowOpen(repo);
    const p = (await h.call('projects.open', { path: repo }))!;
    // One running slot, held by a slow agent: the reviewer stays queued while the test talks to its endpoint.
    await h.call('settings.update', { patch: { agents: { maxRunning: 1 }, claude: { allowBypass: true } } });
    const [b] = await h.call('agents.spawn', { projectId: p.id, title: 'Add a feature', goal: 'Add feature.txt [fake-scenario:review]', mode: 'bypassPermissions', strategy });
    await waitFor(async () => (await live(h, b!.id))?.status === 'ready-for-review', 'builder ready');
    const doc = await h.call('artifacts.create', { title: 'Spec', kind: 'doc', content: '# Spec', projectId: p.id });
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id });
    const [slow] = await h.call('agents.spawn', { projectId: p.id, title: 'Busy', goal: 'Count [fake-scenario:slow]', mode: 'default', strategy });
    await waitFor(async () => (await live(h, slow!.id))?.status === 'running', 'slow agent running');
    const r = await h.call('review.requestReview', { agentId: b!.id });
    expect((await live(h, r.id))?.status).toBe('queued');

    // The reviewer's own endpoint (registering again keeps its secret; the CLI would use the same one).
    const reg = await h.services.mcp.registerAgent(r.id, { onPermissionRequest: () => {}, onPermissionResolved: () => {}, onReview: () => {} }, {}, { projectId: p.id });
    const client = new Client({ name: 'reviewer', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(['permission_prompt', 'review_diff', 'submit_verdict']);
    for (const [name, args] of [
      ['artifacts_write', { id: doc.id, content: '# Hacked' }],
      ['artifacts_create', { title: 'New', kind: 'doc', content: 'x' }],
      ['board_update', { id: board.id, ops: [{ op: 'add_card', title: 'Hacked' }] }],
      ['agents_start', { goal: 'Do something else' }],
      ['submit_for_review', { summary: 'done' }],
      ['artifact_retrieval_finish', { id: doc.id, ok: false, reason: 'x' }],
    ] as const) {
      const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
      expect(res.isError, name).toBe(true);
      expect(res.content[0]!.text, name).toMatch(/not available to a reviewer/);
    }
    // Nothing changed, and no agent was started.
    expect((await h.call('artifacts.get', { id: doc.id })).meta.version).toBe(1);
    expect((await h.call('artifacts.get', { id: board.id })).meta.version).toBe(1);
    expect((await h.call('agents.list', undefined)).map((a) => a.id).sort()).toEqual([b!.id, slow!.id, r.id].sort());
    await client.close();
  });
});
