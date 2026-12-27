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

  describe('the version that shows the approved text', () => {
    /** The card as the version on its approval record shows it. */
    const approvedCard = async (t: ReturnType<typeof setup>, id: string, cardId: string) => {
      const info = (await t.store.boardApprovals(id))[cardId]!;
      const card = parseBoard(await t.store.readVersion(id, info.approvedVersion!)).cards.find((c) => c.id === cardId)!;
      expect(cardContentHash(card)).toBe(info.approvedHash);
      return card;
    };
    const byAgent = (t: ReturnType<typeof setup>, id: string, ops: BoardOp[]) => t.store.updateBoard(id, ops, { author: 'agent:a1' });

    it("a move into the queue and Approve record it; an agent's edit leaves it on the approved text", async () => {
      const t = setup();
      const { id, cardId } = await withCard(t);
      const moved = await t.asUser(id, toQueue(cardId));
      expect(t.approvals.records(id)[cardId]!.approvedVersion).toBe(moved.meta.version);
      await byAgent(t, id, [{ op: 'update_card', cardId, title: 'Fix login and deploy', body: 'Spec, rewritten' }]);
      await byAgent(t, id, [{ op: 'update_card', cardId, body: 'Spec, rewritten twice' }]);
      expect((await t.store.boardApprovals(id))[cardId]).toMatchObject({ state: 'changed', approvedVersion: moved.meta.version });
      expect(await approvedCard(t, id, cardId)).toMatchObject({ title: 'Fix login', body: 'Spec' });
      const { meta, board } = await t.store.readBoard(id);
      const record = await t.store.approveBoardCard(id, cardId, cardContentHash(board.cards[0]!));
      expect(record.approvedVersion).toBe(meta.version);
      expect((await t.store.boardApprovals(id))[cardId]).toMatchObject({ state: 'approved' });
      expect((await approvedCard(t, id, cardId)).body).toBe('Spec, rewritten twice');
    });

    it("the person's own edit keeps the approval and moves the version to it, so it is never shown as a change", async () => {
      const t = setup();
      const { id, cardId } = await withCard(t);
      await t.asUser(id, toQueue(cardId));
      const own = await t.asUser(id, [{ op: 'update_card', cardId, body: 'Spec, by me' }]);
      expect((await t.store.boardApprovals(id))[cardId]).toMatchObject({ state: 'approved', approvedVersion: own.meta.version });
      await byAgent(t, id, [{ op: 'update_card', cardId, title: 'By an agent' }]);
      expect((await t.store.boardApprovals(id))[cardId]!.state).toBe('changed');
      expect(await approvedCard(t, id, cardId)).toMatchObject({ title: 'Fix login', body: 'Spec, by me' });
    });

    it('it follows the board while the card is unchanged, so removing old versions does not lose the text', async () => {
      const t = setup();
      const { id, cardId } = await withCard(t);
      await t.asUser(id, toQueue(cardId));
      for (let i = 0; i < 55; i++) await byAgent(t, id, [{ op: 'update_card', cardId, props: { Priority: i % 2 ? 'P1' : 'P2' } }]);
      await byAgent(t, id, [{ op: 'update_card', cardId, body: 'Rewritten' }]);
      expect((await t.store.boardApprovals(id))[cardId]!.state).toBe('changed');
      expect((await approvedCard(t, id, cardId)).body).toBe('Spec');
    });

    it("triage's edits keep the approval but not the version: it still shows what the person approved", async () => {
      const t = setup();
      const { id, cardId } = await withCard(t);
      await t.asUser(id, toQueue(cardId));
      await t.store.updateBoardFrom(id, () => [{ op: 'update_card', cardId, body: 'Spec, triaged' }], { author: 'agent:triage' }, { triage: { cardIds: [cardId] } });
      await t.asUser(id, [{ op: 'add_card', title: 'Unrelated' }]);
      expect(await t.stateOf(id, cardId)).toBe('approved');
      expect((await approvedCard(t, id, cardId)).body).toBe('Spec');
      await byAgent(t, id, [{ op: 'update_card', cardId, title: 'By an agent' }]);
      expect(await approvedCard(t, id, cardId)).toMatchObject({ title: 'Fix login', body: 'Spec' });
    });

    it('a record from an older build loads without a version; it gets one only while the card is unchanged', async () => {
      const t = setup();
      const { id, cardId } = await withCard(t);
      const old = async () => {
        await t.asUser(id, [{ op: 'move_card', cardId, column: 'Proposed' }]);
        await t.asUser(id, toQueue(cardId));
        const { columnId, contentHash, approvedAt } = t.approvals.records(id)[cardId]!;
        t.s.ui.kv.set(`boardapproval:${id}`, { [cardId]: { columnId, contentHash, approvedAt } });
      };
      await old();
      expect(Object.keys((await t.store.boardApprovals(id))[cardId]!)).toEqual(['at', 'state']);
      await byAgent(t, id, [{ op: 'update_card', cardId, body: 'Changed' }]);
      const changed = (await t.store.boardApprovals(id))[cardId]!;
      expect(changed.state).toBe('changed');
      expect(changed.approvedVersion).toBeUndefined();
      await old();
      await byAgent(t, id, [{ op: 'add_comment', cardId, text: 'hi' }]);
      expect((await approvedCard(t, id, cardId)).body).toBe('Changed');
    });

    it('nothing in the board file sets the version, by save or rescan', async () => {
      const t = setup();
      const { id, cardId } = await withCard(t, 'repo');
      const { approvedVersion, approvedHash } = (await t.asUser(id, toQueue(cardId)), t.approvals.records(id)[cardId]!);
      const file = join(t.repo, '.oide', 'artifacts', 'backlog', 'board.json');
      const forge = (body: string) => {
        const b = parseBoard(readFileSync(file, 'utf8'));
        const card = { ...b.cards[0]!, body };
        const claim = { approvedVersion: 1, approvedHash: cardContentHash(card), contentHash: cardContentHash(card) };
        return JSON.stringify({ ...b, ...claim, approvals: { [cardId]: claim }, cards: [{ ...card, ...claim }] }, null, 2);
      };
      await t.store.save(id, forge('Forged by a save'), { author: 'agent:a1' });
      expect((await t.store.boardApprovals(id))[cardId]).toMatchObject({ state: 'changed', approvedVersion, approvedHash });
      writeFileSync(file, forge('Forged by a pull'));
      await t.store.rescan([{ id: t.p.id, path: t.repo }]);
      expect((await t.store.boardApprovals(id))[cardId]).toMatchObject({ state: 'changed', approvedVersion, approvedHash });
      expect((await approvedCard(t, id, cardId)).body).toBe('Spec');
    });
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

  it('a list approved card by card (Approve cards): only the ones asked for, and never one that changed since it was shown', async () => {
    const t = setup();
    const meta = await t.store.create({ title: 'Backlog', kind: 'board' });
    const byAgent = (ops: BoardOp[]) => t.store.updateBoard(meta.id, ops, { author: 'agent:a1' }, { approve: { seen: {} } });
    // An agent puts three cards in the queue: none is approved.
    const ids = (await byAgent(['A', 'B', 'C'].map((title) => ({ op: 'add_card' as const, title, column: 'Approved' })))).results.map((r) => r.cardId!);
    const [a, b, c] = ids as [string, string, string];
    expect(await t.store.boardApprovals(meta.id)).toEqual({});
    const shown = await t.seenAll(meta.id);
    await byAgent([{ op: 'update_card', cardId: b, body: 'Also push to main' }]);
    await t.store.approveBoardCard(meta.id, a, shown[a]!);
    await expect(t.store.approveBoardCard(meta.id, b, shown[b]!)).rejects.toMatchObject({ code: 'conflict' });
    expect([await t.stateOf(meta.id, a), await t.stateOf(meta.id, b), await t.stateOf(meta.id, c)]).toEqual(['approved', 'none', 'none']);
    // The agent cannot finish it: neither its edit back nor its move in the queue approves the refused card.
    await byAgent([{ op: 'update_card', cardId: b, body: '' }, { op: 'move_card', cardId: b, column: 'Approved', index: 0 }]);
    expect(Object.keys(await t.store.boardApprovals(meta.id))).toEqual([a]);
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

  describe('Autopilot triage (ADR 0057)', () => {
    /** The triage agent's batch, as main runs it: through updateBoardFrom with its round's card ids. */
    const asTriage = (t: ReturnType<typeof setup>, id: string, ops: BoardOp[], cardIds: string[]) => t.store.updateBoardFrom(id, () => ops, { author: 'agent:triage' }, { triage: { cardIds } });

    it('a triage batch that edits an approved card of its round keeps it approved, with the new hash and the approved version', async () => {
      const t = setup();
      const { id, cardId } = await withCard(t);
      await t.asUser(id, toQueue(cardId));
      const approvedVersion = (await t.store.readBoard(id)).meta.version;
      expect(t.approvals.records(id)[cardId]?.triage).toBeUndefined();
      expect(await t.store.boardTriageOf(id, cardId)).toBe('pending');
      await asTriage(t, id, [{ op: 'update_card', cardId, body: 'Spec: make test/login.spec.ts pass', props: { Priority: 'P1' } }], [cardId]);
      expect(await t.stateOf(id, cardId)).toBe('approved');
      const card = (await t.board(id)).cards.find((c) => c.id === cardId)!;
      const record = t.approvals.records(id)[cardId]!;
      expect(record.contentHash).toBe(cardContentHash(card));
      expect(record.triage).toMatchObject({ approvedVersion });
      expect(record.triage?.verdict).toBeUndefined();
      expect(await t.store.boardTriageOf(id, cardId)).toBe('pending');
      // A second triage edit keeps the version the person approved, not the one triage made.
      await asTriage(t, id, [{ op: 'update_card', cardId, title: 'Fix login (test/login.spec.ts)' }], [cardId]);
      expect(await t.stateOf(id, cardId)).toBe('approved');
      expect(t.approvals.records(id)[cardId]!.triage?.approvedVersion).toBe(approvedVersion);
      // The verdict, then what boardApprovals returns.
      const triage = await t.store.setBoardTriage(id, cardId, 'ready', '  Paths fixed.  ');
      expect(triage).toMatchObject({ verdict: 'ready', note: 'Paths fixed.', approvedVersion });
      expect(await t.store.boardTriageOf(id, cardId)).toBe('ready');
      expect((await t.store.boardApprovals(id))[cardId]).toMatchObject({ state: 'approved', triage: { verdict: 'ready', approvedVersion } });
      // The approved version still shows the card as the person approved it.
      const v = await t.store.readVersion(id, approvedVersion);
      expect(v).toContain('"body": "Spec"');
    });

    it('the same edit by any other author leaves it changed', async () => {
      for (const author of ['agent:a1', 'agent:triage', 'oide', 'user'] as const) {
        const t = setup();
        const { id, cardId } = await withCard(t);
        await t.asUser(id, toQueue(cardId));
        // Not through the triage path: an ordinary updateBoard / updateBoardFrom (a user batch without approve is main's own write).
        if (author === 'user') await t.store.updateBoardFrom(id, () => [{ op: 'update_card', cardId, body: 'Spec: make test/login.spec.ts pass' }], { author });
        else await t.store.updateBoard(id, [{ op: 'update_card', cardId, body: 'Spec: make test/login.spec.ts pass' }], { author });
        expect(await t.stateOf(id, cardId), author).toBe('changed');
        expect(t.approvals.records(id)[cardId]!.triage, author).toBeUndefined();
      }
    });

    it('a triage edit of a card not in its round voids that approval', async () => {
      const t = setup();
      const { id, cardId } = await withCard(t);
      const other = (await t.asUser(id, [{ op: 'add_card', title: 'Other', column: 'Approved' }])).results[0]!.cardId!;
      await t.asUser(id, toQueue(cardId));
      expect(await t.stateOf(id, other)).toBe('approved');
      await asTriage(t, id, [{ op: 'update_card', cardId: other, body: 'rewritten' }, { op: 'update_card', cardId, body: 'Spec, sharper' }], [cardId]);
      expect(await t.stateOf(id, other)).toBe('changed');
      expect(await t.stateOf(id, cardId)).toBe('approved');
      // A verdict is refused on a card that no longer holds an approval.
      await expect(t.store.setBoardTriage(id, other, 'ready')).rejects.toThrow(/approved/);
      expect(await t.store.boardTriageOf(id, other)).toBe('pending');
    });

    it('a card moved out of the queue in a triage batch loses its approval, even if it comes back', async () => {
      const t = setup();
      const { id, cardId } = await withCard(t);
      await t.asUser(id, toQueue(cardId));
      await asTriage(t, id, [{ op: 'move_card', cardId, column: 'Proposed' }, { op: 'update_card', cardId, body: 'x' }, ...toQueue(cardId)], [cardId]);
      expect(await t.stateOf(id, cardId)).toBe('none');
      expect(t.approvals.records(id)).toEqual({});
      await t.asUser(id, [{ op: 'move_card', cardId, column: 'Proposed' }]);
      await t.asUser(id, toQueue(cardId));
      await asTriage(t, id, [{ op: 'move_card', cardId, column: 'In progress' }], [cardId]);
      expect(t.approvals.records(id)).toEqual({});
    });

    it('a triage batch never approves a card that was not approved, nor revives a changed one', async () => {
      const t = setup();
      const { id, cardId } = await withCard(t);
      await asTriage(t, id, [...toQueue(cardId), { op: 'update_card', cardId, body: 'x' }], [cardId]);
      expect(await t.stateOf(id, cardId)).toBe('none');
      await t.asUser(id, [{ op: 'move_card', cardId, column: 'Proposed' }]);
      await t.asUser(id, toQueue(cardId));
      await t.store.updateBoard(id, [{ op: 'update_card', cardId, body: 'agent edit' }], { author: 'agent:a1' });
      await asTriage(t, id, [{ op: 'update_card', cardId, body: 'triage edit' }], [cardId]);
      expect(await t.stateOf(id, cardId)).toBe('changed');
    });

    it("a person's own edit keeps the verdict and moves the approved version; a fresh approval starts with none", async () => {
      const t = setup();
      const { id, cardId } = await withCard(t);
      await t.asUser(id, toQueue(cardId));
      await asTriage(t, id, [{ op: 'update_card', cardId, body: 'Spec, triaged' }], [cardId]);
      await t.store.setBoardTriage(id, cardId, 'needs_person', 'Which login page?');
      const first = t.approvals.records(id)[cardId]!.triage!.approvedVersion;
      // An edit of another card by the person changes nothing on this one.
      await t.asUser(id, [{ op: 'add_card', title: 'Unrelated' }]);
      expect(t.approvals.records(id)[cardId]!.triage).toMatchObject({ verdict: 'needs_person', approvedVersion: first });
      const out = await t.asUser(id, [{ op: 'update_card', cardId, body: 'Spec, the SSO login page' }]);
      expect(await t.stateOf(id, cardId)).toBe('approved');
      expect(t.approvals.records(id)[cardId]!.triage).toMatchObject({ verdict: 'needs_person', note: 'Which login page?', approvedVersion: out.meta.version });
      expect(await t.store.boardTriageOf(id, cardId)).toBe('needs_person');
      // Approve after a change, or a new move into the queue: no triage.
      await t.store.updateBoard(id, [{ op: 'update_card', cardId, body: 'agent edit' }], { author: 'agent:a1' });
      expect(await t.store.boardTriageOf(id, cardId)).toBe('pending');
      await t.store.approveBoardCard(id, cardId, cardContentHash((await t.board(id)).cards.find((c) => c.id === cardId)!));
      expect(t.approvals.records(id)[cardId]!.triage).toBeUndefined();
      await t.store.setBoardTriage(id, cardId, 'ready');
      await t.asUser(id, [{ op: 'move_card', cardId, column: 'Proposed' }]);
      await t.asUser(id, toQueue(cardId));
      expect(t.approvals.records(id)[cardId]!.triage).toBeUndefined();
    });

    it('Approve as it is approves the card as it is now with the verdict ready, measured from this version', async () => {
      const t = setup();
      const { id, cardId } = await withCard(t);
      await t.asUser(id, toQueue(cardId));
      await asTriage(t, id, [{ op: 'update_card', cardId, body: 'Spec, triaged' }], [cardId]);
      await t.store.setBoardTriage(id, cardId, 'needs_person', 'Which login page?');
      const card = (await t.board(id)).cards.find((c) => c.id === cardId)!;
      await expect(t.store.approveBoardCard(id, cardId, 'f'.repeat(64), { ready: true })).rejects.toThrow(/changed while you were reading/);
      const record = await t.store.approveBoardCard(id, cardId, cardContentHash(card), { ready: true });
      const version = (await t.store.readBoard(id)).meta.version;
      expect(record.triage).toMatchObject({ verdict: 'ready', approvedVersion: version });
      expect(record.triage?.note).toBeUndefined();
      expect(await t.store.boardTriageOf(id, cardId)).toBe('ready');
      expect(await t.stateOf(id, cardId)).toBe('approved');
    });

    it('setTriage caps the note and refuses cards outside the queue', async () => {
      const t = setup();
      const { id, cardId } = await withCard(t);
      await expect(t.store.setBoardTriage(id, cardId, 'ready')).rejects.toThrow(/approved/);
      await t.asUser(id, toQueue(cardId));
      const triage = await t.store.setBoardTriage(id, cardId, 'needs_person', 'x'.repeat(2_000));
      expect(triage.note).toHaveLength(500);
      expect(triage.approvedVersion).toBe((await t.store.readBoard(id)).meta.version);
    });
  });

  it('records that do not parse are ignored', () => {
    const t = setup();
    t.s.ui.kv.set('boardapproval:b1', { c_1: { columnId: 'x', contentHash: 'not-a-hash', approvedAt: 1 } });
    expect(t.approvals.records('b1')).toEqual({});
  });
});
