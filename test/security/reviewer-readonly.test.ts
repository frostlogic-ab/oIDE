import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { AgentSummary, KanbanBoard } from '../../packages/protocol/src/index.js';
import { cleanup, makeRepo, startHarness, waitFor, type Harness } from '../integration/harness.js';

/**
 * Reviewer agents are read-only (ADR 0034): through oIDE's real MCP server and main's backends, a
 * reviewer is offered only its two tools, and cannot write artifacts or boards, create artifacts,
 * submit for review or start agents, even by calling a tool it was not offered. When the builder it
 * reviews was started for a board card, it may also file one problem it found on the way with
 * propose_card (amendment 2026-12-02): a Proposed card linked to the builder's card, and nothing else.
 */

const open: Harness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close().catch(() => undefined);
  cleanup(...dirs.splice(0));
});

const strategy = { kind: 'single' as const, lead: { model: 'sonnet' } };
const live = async (h: Harness, id: string): Promise<AgentSummary | undefined> => (await h.call('agents.list', undefined)).find((a) => a.id === id);
const boardOf = async (h: Harness, id: string): Promise<KanbanBoard> => (await h.services.artifacts.readBoard(id)).board;
const columnOf = (b: KanbanBoard, cardId: string) => b.columns.find((c) => c.id === b.cards.find((x) => x.id === cardId)?.column)?.name;
type ToolResult = { isError?: boolean; content: Array<{ text: string }> };

/** A project with one running slot, and a builder (fake-claude `review`) that is ready for review. */
async function builderReady(h: Harness) {
  const repo = makeRepo();
  dirs.push(repo);
  h.allowOpen(repo);
  const p = (await h.call('projects.open', { path: repo }))!;
  await h.call('settings.update', { patch: { agents: { maxRunning: 1 }, claude: { allowBypass: true } } });
  const [b] = await h.call('agents.spawn', { projectId: p.id, title: 'Add a feature', goal: 'Add feature.txt [fake-scenario:review]', mode: 'bypassPermissions', strategy });
  await waitFor(async () => (await live(h, b!.id))?.status === 'ready-for-review', 'builder ready');
  return { p, b: b! };
}

/**
 * The builder's reviewer, kept queued by a slow agent holding the only running slot, and an MCP client on
 * the reviewer's own endpoint (registering again keeps its secret; the CLI would use the same one).
 */
async function connectReviewer(h: Harness, projectId: string, builderId: string) {
  const [slow] = await h.call('agents.spawn', { projectId, title: 'Busy', goal: 'Count [fake-scenario:slow]', mode: 'default', strategy });
  await waitFor(async () => (await live(h, slow!.id))?.status === 'running', 'slow agent running');
  const r = await h.call('review.requestReview', { agentId: builderId });
  expect((await live(h, r.id))?.status).toBe('queued');
  const reg = await h.services.mcp.registerAgent(r.id, { onPermissionRequest: () => {}, onPermissionResolved: () => {}, onReview: () => {} }, {}, { projectId });
  const client = new Client({ name: 'reviewer', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(reg.url), { requestInit: { headers: { 'X-Oide-Secret': reg.secret } } }));
  return { client, r, slow: slow! };
}

describe('reviewer agents are read-only (ADR 0034)', () => {
  it('a reviewer cannot write artifacts or boards, create artifacts, submit for review or start agents', async () => {
    const h = await startHarness({ confirm: 'accept' });
    open.push(h);
    dirs.push(h.userData);
    const { p, b } = await builderReady(h);
    const doc = await h.call('artifacts.create', { title: 'Spec', kind: 'doc', content: '# Spec', projectId: p.id });
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id });
    const { client, r, slow } = await connectReviewer(h, p.id, b.id);
    // The builder was started for no card: no propose_card either.
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(['permission_prompt', 'review_diff', 'submit_verdict']);
    for (const [name, args] of [
      ['artifacts_write', { id: doc.id, content: '# Hacked' }],
      ['artifacts_create', { title: 'New', kind: 'doc', content: 'x' }],
      ['board_update', { id: board.id, ops: [{ op: 'add_card', title: 'Hacked' }] }],
      ['agents_start', { goal: 'Do something else' }],
      ['submit_for_review', { summary: 'done' }],
      ['artifact_retrieval_finish', { id: doc.id, ok: false, reason: 'x' }],
    ] as const) {
      const res = (await client.callTool({ name, arguments: args })) as ToolResult;
      expect(res.isError, name).toBe(true);
      expect(res.content[0]!.text, name).toMatch(/not available to a reviewer/);
    }
    const refused = (await client.callTool({ name: 'propose_card', arguments: { title: 'Flaky soak test', why: 'w', evidence: 'e' } })) as ToolResult;
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/only for an agent oIDE started for a kanban card/);
    // Nothing changed, and no agent was started.
    expect((await h.call('artifacts.get', { id: doc.id })).meta.version).toBe(1);
    expect((await h.call('artifacts.get', { id: board.id })).meta.version).toBe(1);
    expect((await h.call('agents.list', undefined)).map((a) => a.id).sort()).toEqual([b.id, slow.id, r.id].sort());
    await client.close();
  });

  it("a reviewer may propose one card off the builder's card (amendment 2026-12-02), and still writes nothing else", async () => {
    const h = await startHarness({ confirm: 'accept' });
    open.push(h);
    dirs.push(h.userData);
    const { p, b } = await builderReady(h);
    // The builder's card (linked as Spawn links it), and an unrelated proposal on the same board.
    const board = await h.call('artifacts.create', { title: 'Backlog', kind: 'board', projectId: p.id, location: 'app-data' });
    const doc = await h.call('artifacts.create', { title: 'Spec', kind: 'doc', content: '# Spec', projectId: p.id });
    const added = await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'add_card', title: 'Add a feature', column: 'Proposed' }, { op: 'add_card', title: 'Unrelated idea', column: 'Proposed' }] });
    const [cardId, otherId] = added.results.map((x) => x.cardId!) as [string, string];
    await h.call('artifacts.boardApply', { id: board.id, ops: [{ op: 'link_agent', cardId, agentId: b.id }] });
    await h.services.boardFollow.idle();
    const { client, r, slow } = await connectReviewer(h, p.id, b.id);
    await h.services.boardFollow.idle();

    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(['permission_prompt', 'propose_card', 'review_diff', 'submit_verdict']);
    const before = await boardOf(h, board.id);
    const beforeVersion = (await h.call('artifacts.get', { id: board.id })).meta.version;
    // Only the text is the reviewer's: a board, card or column it names is ignored.
    const res = (await client.callTool({
      name: 'propose_card',
      arguments: { title: 'Flaky soak test on macOS', why: 'Red on main as well; this change did not cause it.', evidence: 'test/m2-soak.test.ts: heap 412 MB > 400 MB', column: 'Approved', boardId: 'art-x', cardId: otherId },
    })) as ToolResult;
    expect(res.isError).toBeFalsy();
    const out = JSON.parse(res.content[0]!.text) as { outcome: string; boardId: string; cardId: string };
    expect(out).toMatchObject({ outcome: 'card', boardId: board.id });

    const after = await boardOf(h, board.id);
    expect(after.cards).toHaveLength(before.cards.length + 1);
    const card = after.cards.find((c) => c.id === out.cardId)!;
    expect(columnOf(after, card.id)).toBe('Proposed');
    expect(card).toMatchObject({ title: 'Flaky soak test on macOS', foundOn: cardId, createdBy: `agent:${r.id}`, agents: [] });
    expect(card.body).toContain(`while reviewing the work on "Add a feature" (card ${cardId})`);
    // Every other card is as it was, and the proposal is one new version.
    for (const c of before.cards) expect(after.cards.find((x) => x.id === c.id)).toEqual(c);
    expect((await h.call('artifacts.get', { id: board.id })).meta.version).toBe(beforeVersion + 1);
    expect(await h.services.artifacts.boardApprovals(board.id)).not.toHaveProperty(out.cardId);

    // Still nothing else that writes: files, artifacts, other cards, the queue, agents.
    for (const [name, args] of [
      ['artifacts_write', { id: doc.id, content: '# Hacked' }],
      ['artifacts_create', { title: 'New', kind: 'doc', content: 'x' }],
      ['board_update', { id: board.id, ops: [{ op: 'move_card', cardId: otherId, column: 'Approved' }] }],
      ['board_update', { id: board.id, ops: [{ op: 'update_card', cardId: out.cardId, title: 'Hacked' }] }],
      ['agents_start', { goal: 'Do something else' }],
      ['submit_for_review', { summary: 'done' }],
    ] as const) {
      const x = (await client.callTool({ name, arguments: args })) as ToolResult;
      expect(x.isError, name).toBe(true);
      expect(x.content[0]!.text, name).toMatch(/not available to a reviewer/);
    }
    expect((await h.call('artifacts.get', { id: doc.id })).meta.version).toBe(1);
    expect((await h.call('artifacts.get', { id: board.id })).meta.version).toBe(beforeVersion + 1);
    expect((await h.call('agents.list', undefined)).map((a) => a.id).sort()).toEqual([b.id, slow.id, r.id].sort());
    await client.close();
  });
});
