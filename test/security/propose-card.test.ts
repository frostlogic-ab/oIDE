import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ArtifactStore, openStore } from '../../packages/store/src/index.js';
import { mcpArtifacts } from '../../apps/desktop/src/main/services/core.js';

/**
 * Found on the way (kanban-boards.md): a builder started for a card files a problem it did not cause with
 * propose_card. Main picks the board, the source card and the column; the agent gives only the text.
 */
async function setup() {
  const s = openStore(':memory:');
  const repo = mkdtempSync(join(tmpdir(), 'oide-propose-repo-'));
  const other = mkdtempSync(join(tmpdir(), 'oide-propose-other-'));
  const p = s.projects.open(repo, { name: 'web' });
  const q = s.projects.open(other, { name: 'api' });
  const store = new ArtifactStore({ db: s.database, appDataDir: mkdtempSync(join(tmpdir(), 'oide-propose-data-')), projectPath: (id) => s.projects.pathOf(id) });
  const b = await store.create({ title: 'Backlog', kind: 'board', projectId: p.id });
  const seeded = await store.updateBoard(
    b.id,
    [
      { op: 'add_card', title: 'Budget per card for unattended work', column: 'In progress' },
      { op: 'add_card', title: 'Ship the settings page', column: 'Approved' },
      { op: 'add_card', title: 'macOS runner not acquired', column: 'Proposed' },
    ],
    { author: 'user' },
  );
  const [source, queued, open] = seeded.results.map((r) => r.cardId!) as [string, string, string];
  // The reviewer's link is the builder's card (main resolves its `reviewOf`, ADR 0034 amendment 2026-12-02).
  const links = new Map<string, { boardId: string; cardId: string; by: 'builder' | 'reviewer' }>([
    ['builder', { boardId: b.id, cardId: source, by: 'builder' }],
    ['reviewer', { boardId: b.id, cardId: source, by: 'reviewer' }],
  ]);
  const proposed: Array<[string, string]> = [];
  const backend = mcpArtifacts(store, () => true, {
    agentTitle: (id) => (id === 'builder' ? 'Budget per card' : undefined),
    proposalCardOf: (id) => links.get(id),
    onCardProposed: (by, outcome) => proposed.push([by, outcome]),
  });
  return { store, backend, b, p, q, source, queued, open, links, proposed };
}

const input = { title: 'm2-soak heap flake', why: 'Also red on main macOS CI; this card did not cause it.', evidence: 'test/m2-soak.test.ts: heap 412 MB > 400 MB on macos-14' };

describe('propose_card (found on the way)', () => {
  it('adds one card in Proposed with the evidence, by the agent, linked to its own card', async () => {
    const { store, backend, b, p, source, proposed } = await setup();
    const before = (await store.readBoard(b.id)).board;
    const out = await backend.proposeCard!({ agentId: 'builder', projectId: p.id }, input);
    expect(out).toMatchObject({ outcome: 'card', boardId: b.id, title: input.title, column: 'Proposed' });
    const { board } = await store.readBoard(b.id);
    expect(board.cards).toHaveLength(before.cards.length + 1);
    const card = board.cards.find((c) => c.id === out.cardId)!;
    expect(board.columns.find((c) => c.id === card.column)?.name).toBe('Proposed');
    expect(card).toMatchObject({ title: input.title, createdBy: 'agent:builder', foundOn: source, agents: [] });
    expect(card.body).toContain(input.evidence);
    expect(card.body).toContain(input.why);
    // No other card changed.
    for (const c of before.cards) expect(board.cards.find((x) => x.id === c.id)).toEqual(c);
    expect(proposed).toEqual([['builder', 'card']]);
  });

  it("a reviewer's proposal hangs off the builder's card and is reported as by: reviewer", async () => {
    const { store, backend, b, p, source, open, proposed } = await setup();
    const before = (await store.readBoard(b.id)).board;
    const out = await backend.proposeCard!({ agentId: 'reviewer', projectId: p.id }, input);
    expect(out).toMatchObject({ outcome: 'card', boardId: b.id, column: 'Proposed' });
    const { board } = await store.readBoard(b.id);
    expect(board.cards).toHaveLength(before.cards.length + 1);
    const card = board.cards.find((c) => c.id === out.cardId)!;
    expect(card).toMatchObject({ createdBy: 'agent:reviewer', foundOn: source, agents: [] });
    expect(card.body).toContain(`while reviewing the work on "Budget per card for unattended work" (card ${source})`);
    for (const c of before.cards) expect(board.cards.find((x) => x.id === c.id)).toEqual(c);
    expect(await store.boardApprovals(b.id)).not.toHaveProperty(out.cardId);
    // A near-duplicate becomes a comment, also by: reviewer.
    expect(await backend.proposeCard!({ agentId: 'reviewer', projectId: p.id }, { ...input, title: 'The macOS runner is not being acquired' })).toMatchObject({ outcome: 'comment', cardId: open });
    expect((await store.readBoard(b.id)).board.cards.find((c) => c.id === open)!.comments[0]!.text).toMatch(/^Found on the way again, while reviewing the work on/);
    expect(proposed).toEqual([['reviewer', 'card'], ['reviewer', 'comment']]);
  });

  it('cannot reach the queue: the card is not approved and not in the queue column', async () => {
    const { store, backend, b, p } = await setup();
    const out = await backend.proposeCard!({ agentId: 'builder', projectId: p.id }, { ...input, priority: 'P2' });
    const { board } = await store.readBoard(b.id);
    const card = board.cards.find((c) => c.id === out.cardId)!;
    expect(card.column).not.toBe(board.roles!.queue);
    expect(await store.boardApprovals(b.id)).not.toHaveProperty(out.cardId);
  });

  it('a near-duplicate of an open card becomes a comment on it, signed by the agent', async () => {
    const { store, backend, b, p, open, proposed } = await setup();
    const before = (await store.readBoard(b.id)).board;
    const out = await backend.proposeCard!({ agentId: 'builder', projectId: p.id }, { ...input, title: 'The macOS runner is not being acquired' });
    expect(out).toMatchObject({ outcome: 'comment', cardId: open, title: 'macOS runner not acquired' });
    const { board } = await store.readBoard(b.id);
    expect(board.cards).toHaveLength(before.cards.length);
    const card = board.cards.find((c) => c.id === open)!;
    expect(card.comments).toHaveLength(1);
    expect(card.comments[0]).toMatchObject({ author: 'agent:builder', authorName: 'Budget per card' });
    expect(card.comments[0]!.text).toContain(input.evidence);
    expect(proposed).toEqual([['builder', 'comment']]);
  });

  it('never writes on an approved or in-progress card: a near-duplicate there is reported, nothing changes', async () => {
    const { store, backend, b, p, queued, source, proposed } = await setup();
    const before = await store.readBoard(b.id);
    const approvalsBefore = await store.boardApprovals(b.id);
    expect(await backend.proposeCard!({ agentId: 'builder', projectId: p.id }, { ...input, title: 'Ship the settings pages' })).toMatchObject({ outcome: 'existing', cardId: queued, column: 'Approved' });
    expect(await backend.proposeCard!({ agentId: 'builder', projectId: p.id }, { ...input, title: 'Budget per card for unattended work' })).toMatchObject({ outcome: 'existing', cardId: source, column: 'In progress' });
    const after = await store.readBoard(b.id);
    expect(after.meta.version).toBe(before.meta.version);
    expect(after.board).toEqual(before.board);
    expect(await store.boardApprovals(b.id)).toEqual(approvalsBefore);
    expect(proposed).toEqual([['builder', 'existing'], ['builder', 'existing']]);
  });

  it('only for an agent linked to a card on a board it may see', async () => {
    const { store, backend, b, p, q, links } = await setup();
    expect(backend.proposalCardOf!({ agentId: 'builder', projectId: p.id })).toMatchObject({ boardId: b.id });
    expect(backend.proposalCardOf!({ agentId: 'stranger', projectId: p.id })).toBeUndefined();
    await expect(backend.proposeCard!({ agentId: 'stranger', projectId: p.id }, input)).rejects.toThrow(/only for an agent/);
    // A link to another project's board is not offered and refused.
    const theirs = await store.create({ title: 'API backlog', kind: 'board', projectId: q.id });
    const theirCard = (await store.updateBoard(theirs.id, [{ op: 'add_card', title: 'x' }], { author: 'user' })).results[0]!.cardId!;
    links.set('builder', { boardId: theirs.id, cardId: theirCard, by: 'builder' });
    expect(backend.proposalCardOf!({ agentId: 'builder', projectId: p.id })).toBeUndefined();
    await expect(backend.proposeCard!({ agentId: 'builder', projectId: p.id }, input)).rejects.toThrow(/not available to this agent/);
    expect((await store.readBoard(theirs.id)).board.cards).toHaveLength(1);
  });
});
