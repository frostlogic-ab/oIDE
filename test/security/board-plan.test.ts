import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptanceCriteria, resolveRoles, type BoardPlanRefusal } from '../../packages/protocol/src/index.js';
import { ArtifactStore, openStore } from '../../packages/store/src/index.js';
import { mcpArtifacts } from '../../apps/desktop/src/main/services/core.js';

/**
 * Plan with an agent (kanban-boards.md › Plan with an agent): a board's planning agent may only add cards
 * to the plan column (Proposed on a new board) and change the cards it added there. Main enforces it on
 * every board_update, whatever the agent sends.
 */
async function setup() {
  const s = openStore(':memory:');
  const repo = mkdtempSync(join(tmpdir(), 'oide-plan-repo-'));
  const p = s.projects.open(repo, { name: 'web' });
  const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-plan-data-')), projectPath: (id) => s.projects.pathOf(id) });
  const meta = await store.create({ title: 'Backlog', kind: 'board', projectId: p.id });
  const refused: BoardPlanRefusal[] = [];
  const backend = mcpArtifacts(store, () => true, {
    artifactOf: (id) => (id === 'planner' || id === 'editor' ? meta.id : undefined),
    boardPlanOf: (id) => id === 'planner',
    agentTitle: (id) => (id === 'planner' ? 'Plan: add SSO' : undefined),
    onBoardPlanRefused: (r) => refused.push(r),
  });
  // The user's own card in Proposed, and one they approved into the queue.
  const { board: b0 } = await store.readBoard(meta.id);
  const user = await store.updateBoard(
    meta.id,
    [
      { op: 'add_card', title: 'Existing idea', column: 'Proposed' },
      { op: 'add_card', title: 'Approved work', column: 'Approved' },
    ],
    { author: 'user' },
  );
  const [ideaId, approvedId] = user.results.map((r) => r.cardId!);
  const ctx = { agentId: 'planner', projectId: p.id };
  const columnName = (board: typeof b0, id: string) => board.columns.find((c) => c.id === id)?.name;
  return { store, backend, meta, ctx, ideaId: ideaId!, approvedId: approvedId!, refused, columnName };
}

const body = (criteria: string[]) => `## Why\n\nUsers sign in once.\n\n## What to build\n\nThe callback route.\n\n## Acceptance criteria\n\n${criteria.map((c) => `- [ ] ${c}`).join('\n')}`;

describe('a planning agent only adds cards (Plan with an agent)', () => {
  it('produces cards in Proposed with criteria and blockers, and none in the queue', async () => {
    const { store, backend, meta, ctx, ideaId, columnName } = await setup();
    const added = await backend.updateBoard!(ctx, meta.id, [
      { op: 'add_card', title: 'SSO settings', body: body(['The settings page saves the issuer URL']), props: { Priority: 'P1', Effort: 'S' } },
      { op: 'add_card', title: 'SSO callback', body: body(['A valid token signs the user in', 'pnpm test passes']), props: { Priority: 'P1', Effort: 'M' }, column: 'Proposed' },
    ]);
    const [settingsId, callbackId] = added.results.map((r) => r.cardId!);
    await backend.updateBoard!(ctx, meta.id, [
      { op: 'update_card', cardId: callbackId!, blockedBy: [settingsId!, ideaId] },
    ]);
    const { board } = await store.readBoard(meta.id);
    const queue = resolveRoles(board).queue;
    const planned = board.cards.filter((c) => c.createdBy === 'agent:planner');
    expect(planned.map((c) => c.title)).toEqual(['SSO settings', 'SSO callback']);
    for (const c of planned) {
      expect(columnName(board, c.column)).toBe('Proposed');
      expect(c.column).not.toBe(queue);
      expect(acceptanceCriteria(c.body).length).toBeGreaterThan(0);
    }
    expect(planned[1]!.blockedBy).toEqual([settingsId, ideaId]);
    expect(board.cards.filter((c) => c.column === queue).map((c) => c.title)).toEqual(['Approved work']);
  });

  it('refuses cards into the queue, or any column but the plan column', async () => {
    const { store, backend, meta, ctx, refused } = await setup();
    await expect(backend.updateBoard!(ctx, meta.id, [{ op: 'add_card', title: 'Sneak in', column: 'Approved' }])).rejects.toThrow(/Add cards to "Proposed" only: "Approved" is where a person approves cards/);
    await expect(backend.updateBoard!(ctx, meta.id, [{ op: 'add_card', title: 'Start it', column: 'In progress' }])).rejects.toThrow(/"Proposed" only/);
    expect(refused).toEqual(['column', 'column']);
    expect((await store.readBoard(meta.id)).board.cards.some((c) => c.createdBy === 'agent:planner')).toBe(false);
  });

  it('cannot move or edit cards it did not add', async () => {
    const { store, backend, meta, ctx, ideaId, approvedId, refused } = await setup();
    const before = (await store.readBoard(meta.id)).board;
    await expect(backend.updateBoard!(ctx, meta.id, [{ op: 'move_card', cardId: ideaId, column: 'Approved' }])).rejects.toThrow(/move_card is not allowed\. Never move cards, and never into "Approved"/);
    await expect(backend.updateBoard!(ctx, meta.id, [{ op: 'update_card', cardId: ideaId, title: 'Rewritten' }])).rejects.toThrow(/only the cards you added.*"Existing idea" is not one of them/);
    await expect(backend.updateBoard!(ctx, meta.id, [{ op: 'update_card', cardId: approvedId, blockedBy: [ideaId] }])).rejects.toThrow(/only the cards you added/);
    await expect(backend.updateBoard!(ctx, meta.id, [{ op: 'delete_card', cardId: ideaId }])).rejects.toThrow(/delete_card is not allowed/);
    await expect(backend.updateBoard!(ctx, meta.id, [{ op: 'add_comment', cardId: ideaId, text: 'hi' }])).rejects.toThrow(/add_comment is not allowed/);
    expect(refused).toEqual(['op', 'not_own', 'not_own', 'op', 'op']);
    // Nothing changed: no new version, the same cards.
    const after = await store.readBoard(meta.id);
    expect(after.meta.version).toBe(2);
    expect(after.board.cards).toEqual(before.cards);
  });

  it('cannot move its own cards, nor change them once a person moved them out of the plan column', async () => {
    const { store, backend, meta, ctx } = await setup();
    const added = await backend.updateBoard!(ctx, meta.id, [{ op: 'add_card', title: 'Mine' }]);
    const mine = added.results[0]!.cardId!;
    await expect(backend.updateBoard!(ctx, meta.id, [{ op: 'move_card', cardId: mine, column: 'Approved' }])).rejects.toThrow(/move_card is not allowed/);
    // Its own card in Proposed: it may fix it.
    await backend.updateBoard!(ctx, meta.id, [{ op: 'update_card', cardId: mine, title: 'Mine, better', props: { Effort: 'S' } }]);
    // The person approves it: from then on it is theirs.
    await store.updateBoard(meta.id, [{ op: 'move_card', cardId: mine, column: 'Approved' }], { author: 'user' });
    await expect(backend.updateBoard!(ctx, meta.id, [{ op: 'update_card', cardId: mine, body: 'changed' }])).rejects.toThrow(/still in "Proposed"/);
    const card = (await store.readBoard(meta.id)).board.cards.find((c) => c.id === mine)!;
    expect(card.title).toBe('Mine, better');
    expect(card.body).toBe('');
  });

  it("cannot change the board's columns, roles, properties or options", async () => {
    const { backend, meta, ctx, refused } = await setup();
    await expect(backend.updateBoard!(ctx, meta.id, [{ op: 'add_column', name: 'Later' }])).rejects.toThrow(/add_column is not allowed/);
    await expect(backend.updateBoard!(ctx, meta.id, [{ op: 'add_option', property: 'Priority', name: 'P9' }])).rejects.toThrow(/add_option is not allowed/);
    // A new option name in props would add the option: refused, with the options there are.
    await expect(backend.updateBoard!(ctx, meta.id, [{ op: 'add_card', title: 'x', props: { Priority: 'Urgent' } }])).rejects.toThrow(/Use the options there are \(Priority: P0, P1, P2, P3/);
    await expect(backend.updateBoard!(ctx, meta.id, [{ op: 'set_roles', queue: 'Proposed' }])).rejects.toThrow(/Only the user sets column roles/);
    expect(refused).toEqual(['op', 'op', 'board']);
  });

  it("the board's other artifact agents keep their usual rights", async () => {
    const { store, backend, meta, p, ideaId } = await (async () => {
      const s = await setup();
      return { ...s, p: s.ctx.projectId };
    })();
    await backend.updateBoard!({ agentId: 'editor', projectId: p }, meta.id, [{ op: 'move_card', cardId: ideaId, column: 'In progress' }]);
    const { board } = await store.readBoard(meta.id);
    expect(board.columns.find((c) => c.id === board.cards.find((x) => x.id === ideaId)!.column)?.name).toBe('In progress');
  });
});
