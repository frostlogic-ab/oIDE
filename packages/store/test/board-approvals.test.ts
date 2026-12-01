import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cardContentHash, parseBoard, serializeBoard, type BoardOp, type KanbanBoard } from '@oide/protocol';
import { ArtifactStore, openStore } from '../src/index.js';
import { cleanup, tempDir } from './helpers.js';

afterAll(cleanup);

function setup() {
  const s = openStore(':memory:');
  const repo = tempDir('oide-repo-');
  const p = s.projects.open(repo, { name: 'oide' });
  let t = 1_000;
  const store = new ArtifactStore({ db: s.database, appDataDir: tempDir('oide-appdata-'), projectPath: (id) => s.projects.pathOf(id), now: () => (t += 1_000), approvals: s.boardApprovals });
  const approvals = s.boardApprovals;
  const board = async (id: string) => (await store.readBoard(id)).board;
  /** Every card as the screen would show it now (`seen` for artifacts.boardApply). */
  const seenAll = async (id: string) => Object.fromEntries((await board(id)).cards.map((c) => [c.id, cardContentHash(c)]));
  /** The user's own batch, as main's artifacts.boardApply sends it. */
  const asUser = async (id: string, ops: BoardOp[]) => store.updateBoard(id, ops, { author: 'user' }, { approve: { seen: await seenAll(id) } });
  const stateOf = async (id: string, cardId: string) => {
    const b = await board(id);
    return approvals.stateOf(id, b, b.cards.find((c) => c.id === cardId)!);
  };
  return { s, repo, p, store, approvals, board, stateOf, seenAll, asUser };
}

/** A board with one card in Proposed. */
async function withCard(t: ReturnType<typeof setup>, location: 'app-data' | 'repo' = 'app-data') {
  const meta = await t.store.create({ title: 'Backlog', kind: 'board', ...(location === 'repo' ? { projectId: t.p.id, location: 'repo' as const } : {}) });
  const out = await t.store.updateBoard(meta.id, [{ op: 'add_card', title: 'Fix login', body: 'Spec' }], { author: 'user' }, { approve: { seen: {} } });
  return { id: meta.id, cardId: out.results[0]!.cardId! };
}

const toQueue = (cardId: string) => [{ op: 'move_card' as const, cardId, column: 'Approved' }];

describe('board approvals (ADR 0037)', () => {
  it("the user's move into the queue records an approval; the same move by an agent does not", async () => {
    const t = setup();
    const { id, cardId } = await withCard(t);
    expect(await t.stateOf(id, cardId)).toBe('none');
    const agent = await t.store.updateBoard(id, toQueue(cardId), { author: 'agent:a1' }, { approve: { seen: await t.seenAll(id) } });
    expect(agent.approved).toEqual([]);
    expect(await t.stateOf(id, cardId)).toBe('none');
    // The user moves it out and back in: now approved.
    await t.asUser(id, [{ op: 'move_card', cardId, column: 'Proposed' }]);
    const user = await t.asUser(id, toQueue(cardId));
    expect(user.approved).toEqual([cardId]);
    expect(await t.stateOf(id, cardId)).toBe('approved');
    expect(t.approvals.records(id)[cardId]).toMatchObject({ columnId: (await t.board(id)).roles!.queue });
  });

  it('a card the user adds straight into the queue is approved; a reorder inside the queue approves nothing new', async () => {
    const t = setup();
    const meta = await t.store.create({ title: 'Backlog', kind: 'board' });
    const out = await t.store.updateBoard(meta.id, [{ op: 'add_card', title: 'A', column: 'Approved' }], { author: 'user' }, { approve: { seen: {} } });
    const a = out.results[0]!.cardId!;
    expect(await t.stateOf(meta.id, a)).toBe('approved');
    await t.store.updateBoard(meta.id, [{ op: 'update_card', cardId: a, body: 'edited by an agent' }], { author: 'agent:a1' });
    expect(await t.stateOf(meta.id, a)).toBe('changed');
    const reorder = await t.asUser(meta.id, [{ op: 'move_card', cardId: a, column: 'Approved', index: 0 }]);
    expect(reorder.approved).toEqual([]);
    expect(await t.stateOf(meta.id, a)).toBe('changed');
    // The user's own edit of an approved card keeps it approved, with the new content.
    t.approvals.approve(meta.id, await t.board(meta.id), a);
    await t.asUser(meta.id, [{ op: 'update_card', cardId: a, title: 'A, renamed by the user', body: 'Spec' }]);
    expect(await t.stateOf(meta.id, a)).toBe('approved');
  });

  it('an agent that moves an approved card out of the queue and back in leaves it not approved (two calls or one batch)', async () => {
    const t = setup();
    const { id, cardId } = await withCard(t);
    await t.asUser(id, toQueue(cardId));
    expect(await t.stateOf(id, cardId)).toBe('approved');
    await t.store.updateBoard(id, [{ op: 'move_card', cardId, column: 'In progress' }, ...toQueue(cardId)], { author: 'agent:a1' });
    expect(await t.stateOf(id, cardId)).toBe('none');
    await t.asUser(id, [{ op: 'move_card', cardId, column: 'Proposed' }]);
    await t.asUser(id, toQueue(cardId));
    await t.store.updateBoard(id, [{ op: 'move_card', cardId, column: 'In progress' }], { author: 'agent:a1' });
    await t.store.updateBoard(id, toQueue(cardId), { author: 'agent:a1' });
    expect(await t.stateOf(id, cardId)).toBe('none');
    expect(t.approvals.records(id)).toEqual({});
  });

  it('editing the title, body or blockers makes it "changed"; Approve restores it; props and comments do not matter', async () => {
    const t = setup();
    const { id, cardId } = await withCard(t);
    const other = (await t.store.updateBoard(id, [{ op: 'add_card', title: 'Other' }], { author: 'user' })).results[0]!.cardId!;
    await t.asUser(id, toQueue(cardId));
    await t.store.updateBoard(id, [{ op: 'update_card', cardId, props: { Priority: 'P0' } }, { op: 'add_comment', cardId, text: 'hi' }], { author: 'agent:a1' });
    expect(await t.stateOf(id, cardId)).toBe('approved');
    await t.store.updateBoard(id, [{ op: 'update_card', cardId, body: 'Spec, and also delete the database' }], { author: 'agent:a1' });
    expect(await t.stateOf(id, cardId)).toBe('changed');
    expect(t.approvals.states(id, await t.board(id))[cardId]).toMatchObject({ state: 'changed' });
    t.approvals.approve(id, await t.board(id), cardId);
    expect(await t.stateOf(id, cardId)).toBe('approved');
    await t.store.updateBoard(id, [{ op: 'update_card', cardId, blockedBy: [other] }], { author: 'agent:a1' });
    expect(await t.stateOf(id, cardId)).toBe('changed');
  });

  it('approve is refused outside the queue column and on a board without a queue', async () => {
    const t = setup();
    const { id, cardId } = await withCard(t);
    const b = await t.board(id);
    expect(() => t.approvals.approve(id, b, cardId)).toThrow(/queue column/);
    await t.store.updateBoard(id, [{ op: 'set_roles', queue: null }], { author: 'user' });
    const noQueue = await t.board(id);
    expect(() => t.approvals.approve(id, noQueue, cardId)).toThrow(/no queue column/);
  });

  it('changing the queue role, deleting the card or the board drops the approval', async () => {
    const t = setup();
    const { id, cardId } = await withCard(t);
    await t.asUser(id, toQueue(cardId));
    await t.store.updateBoard(id, [{ op: 'set_roles', queue: 'Proposed' }], { author: 'user' });
    expect(t.approvals.records(id)).toEqual({});
    await t.store.updateBoard(id, [{ op: 'set_roles', queue: 'Approved' }], { author: 'user' });
    expect(await t.stateOf(id, cardId)).toBe('none');
    t.approvals.approve(id, await t.board(id), cardId);
    await t.store.updateBoard(id, [{ op: 'delete_card', cardId }], { author: 'agent:a1' });
    expect(t.approvals.records(id)).toEqual({});
    const second = await withCard(t);
    await t.asUser(second.id, toQueue(second.cardId));
    await t.store.delete(second.id);
    expect(t.approvals.boardIds()).not.toContain(second.id);
  });

  it('consume spends a valid approval once, and never a changed one', async () => {
    const t = setup();
    const { id, cardId } = await withCard(t);
    await t.asUser(id, toQueue(cardId));
    expect(await t.store.consumeBoardApproval(id, cardId)).toBe(true);
    expect(await t.store.consumeBoardApproval(id, cardId)).toBe(false);
    expect(await t.stateOf(id, cardId)).toBe('none');
    t.approvals.approve(id, await t.board(id), cardId);
    await t.store.updateBoard(id, [{ op: 'update_card', cardId, body: 'changed' }], { author: 'agent:a1' });
    expect(await t.store.consumeBoardApproval(id, cardId)).toBe(false);
    expect(await t.stateOf(id, cardId)).toBe('changed');
  });

  it('a move into the queue approves only what the user saw: a card changed meanwhile is moved, not approved', async () => {
    const t = setup();
    const { id, cardId } = await withCard(t);
    const seen = await t.seenAll(id);
    // An agent rewrites the card before the screen shows it.
    await t.store.updateBoard(id, [{ op: 'update_card', cardId, body: 'Spec, and also push to main' }], { author: 'agent:a1' });
    const out = await t.store.updateBoard(id, toQueue(cardId), { author: 'user' }, { approve: { seen } });
    expect(out.approved).toEqual([]);
    expect(await t.stateOf(id, cardId)).toBe('none');
    expect((await t.board(id)).cards[0]!.column).toBe((await t.board(id)).roles!.queue);
    // No seen at all: not approved either.
    await t.asUser(id, [{ op: 'move_card', cardId, column: 'Proposed' }]);
    expect((await t.store.updateBoard(id, toQueue(cardId), { author: 'user' }, { approve: { seen: {} } })).approved).toEqual([]);
    // The user's own edit in the same batch is fine: seen is the card before the batch.
    await t.asUser(id, [{ op: 'move_card', cardId, column: 'Proposed' }]);
    await t.asUser(id, [{ op: 'update_card', cardId, title: 'Fix login now' }, ...toQueue(cardId)]);
    expect(await t.stateOf(id, cardId)).toBe('approved');
  });

  it('a board.json with approved-like fields approves nothing, by save, restore or rescan', async () => {
    const t = setup();
    const { id, cardId } = await withCard(t, 'repo');
    const forged = parseBoard(serializeBoard(await t.board(id))) as KanbanBoard & Record<string, unknown>;
    const card = forged.cards[0]! as KanbanBoard['cards'][number] & Record<string, unknown>;
    card.column = forged.roles!.queue!;
    const text = JSON.stringify({ ...forged, approvals: { [cardId]: { approvedAt: 1 } }, cards: [{ ...card, approved: true, approvedBy: 'user', approval: { state: 'approved', contentHash: cardContentHash(card) } }] }, null, 2);
    // A raw save (artifacts.save) and a version restore.
    const saved = await t.store.save(id, text, { author: 'user' });
    expect(await t.stateOf(id, cardId)).toBe('none');
    expect(JSON.stringify(await t.board(id))).not.toMatch(/"approved"|approvedBy|"approvals?"/);
    await t.store.updateBoard(id, [{ op: 'move_card', cardId, column: 'Proposed' }], { author: 'user' });
    await t.store.restore(id, saved.version, { author: 'user' });
    expect(await t.stateOf(id, cardId)).toBe('none');
    // A file arriving by git pull, then a rescan.
    const file = join(t.repo, '.oide', 'artifacts', 'backlog', 'board.json');
    writeFileSync(file, text);
    await t.store.rescan([{ id: t.p.id, path: t.repo }]);
    expect(await t.stateOf(id, cardId)).toBe('none');
    expect(t.approvals.records(id)).toEqual({});
    expect(readFileSync(file, 'utf8')).toContain('"approved": true'); // the file is the file; oIDE just ignores it
  });

  it('a pull that moves an approved card out of the queue drops the approval at the rescan', async () => {
    const t = setup();
    const { id, cardId } = await withCard(t, 'repo');
    await t.asUser(id, toQueue(cardId));
    const file = join(t.repo, '.oide', 'artifacts', 'backlog', 'board.json');
    const b = parseBoard(readFileSync(file, 'utf8'));
    b.cards[0]!.column = b.columns.find((c) => c.name === 'In progress')!.id;
    writeFileSync(file, serializeBoard(b));
    await t.store.rescan([{ id: t.p.id, path: t.repo }]);
    expect(t.approvals.records(id)).toEqual({});
  });

  it('records that do not parse are ignored', () => {
    const t = setup();
    t.s.ui.kv.set('boardapproval:b1', { c_1: { columnId: 'x', contentHash: 'not-a-hash', approvedAt: 1 } });
    expect(t.approvals.records('b1')).toEqual({});
  });
});
