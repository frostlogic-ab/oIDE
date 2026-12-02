import { describe, expect, it } from 'vitest';
import { applyBoardOps, boardForAgent, BoardOpError, defaultBoard, FOUND_ON_THE_WAY_LINE, goalForCard, type KanbanBoard } from './board.js';
import { nearDuplicate, planProposal, PROPOSE_CARD_LIMITS, ProposeCardInput, titleSimilarity } from './board-propose.js';

let n = 0;
const newId = (prefix: string) => `${prefix}_${(n++).toString(36).padStart(10, '0')}`;

/** The default backlog with the builder's card in progress and an open card in Proposed. */
function board(): { b: KanbanBoard; source: string } {
  const b0 = defaultBoard(newId);
  const { board: b } = applyBoardOps(
    b0,
    [
      { op: 'add_card', title: 'Budget per card for unattended work', column: 'In progress' },
      { op: 'add_card', title: 'Antigravity replay log race', column: 'Proposed' },
      { op: 'add_card', title: 'Windows EPERM in the artifacts store', column: 'Shipped' },
    ],
    { author: 'user', newId },
  );
  return { b, source: b.cards[0]!.id };
}

const input = (title: string, extra: Partial<ProposeCardInput> = {}): ProposeCardInput => ({ title, why: 'Red on main macOS CI too; not caused by this card.', evidence: 'test/m2-soak.test.ts: heap grew 412 MB > 400 MB', ...extra });

describe('titleSimilarity', () => {
  it('finds reworded and lightly misspelt titles close, and different problems far', () => {
    expect(titleSimilarity('macOS runner not acquired', 'The macOS runner is not being acquired')).toBeGreaterThanOrEqual(0.8);
    expect(titleSimilarity('Antigravity replay log race', 'Antigravity replay logs race')).toBeGreaterThanOrEqual(0.8);
    expect(titleSimilarity('Antigravity replay log race', 'Antigravty replay log race')).toBeGreaterThanOrEqual(0.8);
    expect(titleSimilarity('Flaky test in the git suite', 'Slow test in the git suite')).toBeLessThan(0.8);
    expect(titleSimilarity('m2-soak heap flake', 'Windows EPERM in the artifacts store')).toBeLessThan(0.3);
  });
});

describe('nearDuplicate', () => {
  it('matches open cards only, never one in a done column', () => {
    const { b } = board();
    expect(nearDuplicate(b, 'The Antigravity replay log race')?.title).toBe('Antigravity replay log race');
    expect(nearDuplicate(b, 'Windows EPERM in artifacts store')).toBeUndefined();
    expect(nearDuplicate(b, 'Git-heavy suites take 170 s')).toBeUndefined();
  });
});

describe('planProposal', () => {
  it('adds one card to Proposed (never the queue), as written, with the evidence and a link to the source card', () => {
    const { b, source } = board();
    const plan = planProposal(b, source, input('m2-soak heap flake on macOS'));
    expect(plan.kind).toBe('card');
    expect(plan.ops).toHaveLength(1);
    const out = applyBoardOps(b, plan.ops, { author: 'agent:a1', authorName: 'Budget', newId });
    const card = out.board.cards.find((c) => c.id === out.results[0]!.cardId)!;
    expect(out.board.columns.find((c) => c.id === card.column)?.name).toBe('Proposed');
    expect(card.column).not.toBe(b.roles!.queue);
    expect(card).toMatchObject({ title: 'm2-soak heap flake on macOS', createdBy: 'agent:a1', foundOn: source, agents: [] });
    expect(card.body).toContain('412 MB');
    expect(card.body).toContain('Budget per card for unattended work');
    expect(card.props).toEqual({});
    // Nothing else changed: no other card was touched.
    for (const c of b.cards) expect(out.board.cards.find((x) => x.id === c.id)).toEqual(c);
  });

  it('a near-duplicate of an open card becomes one comment on it, not a card', () => {
    const { b, source } = board();
    const dup = b.cards[1]!;
    const plan = planProposal(b, source, input('Antigravity replay log race (again)'));
    expect(plan).toMatchObject({ kind: 'comment', cardId: dup.id, title: dup.title });
    const out = applyBoardOps(b, plan.ops, { author: 'agent:a1', newId });
    expect(out.board.cards).toHaveLength(b.cards.length);
    const after = out.board.cards.find((c) => c.id === dup.id)!;
    expect(after.comments).toHaveLength(1);
    expect(after.comments[0]).toMatchObject({ author: 'agent:a1' });
    expect(after.comments[0]!.text).toContain('412 MB');
    expect(after.title).toBe(dup.title);
    expect(after.column).toBe(dup.column);
  });

  it('a near-duplicate of an approved or in-progress card writes nothing: it is already tracked', () => {
    const { b, source } = board();
    const plan = planProposal(b, source, input('Budget per card for unattended work'));
    expect(plan).toMatchObject({ kind: 'existing', cardId: source, column: 'In progress', ops: [] });
    const { board: queued, results } = applyBoardOps(b, [{ op: 'add_card', title: 'Ship the settings page', column: 'Approved' }], { author: 'user', newId });
    expect(planProposal(queued, source, input('Ship the settings pages'))).toMatchObject({ kind: 'existing', cardId: results[0]!.cardId, column: 'Approved', ops: [] });
  });

  it('never above P2: P2 or P3 only when the board has that option, and P0 or P1 are refused', () => {
    const { b, source } = board();
    const priority = b.properties.find((p) => p.name === 'Priority')!;
    const plan = planProposal(b, source, input('Slow git suites', { priority: 'P2' }));
    const out = applyBoardOps(b, plan.ops, { author: 'agent:a1', newId });
    const card = out.board.cards.find((c) => c.id === out.results[0]!.cardId)!;
    expect(priority.options!.find((o) => o.id === card.props[priority.id])?.name).toBe('P2');
    expect(ProposeCardInput.safeParse(input('x', { priority: 'P1' as never })).success).toBe(false);
    expect(ProposeCardInput.safeParse(input('x', { priority: 'P0' as never })).success).toBe(false);
    // A board whose Priority has no P3 gets no priority, and no new option.
    const noP3 = structuredClone(b);
    noP3.properties.find((p) => p.name === 'Priority')!.options = priority.options!.filter((o) => o.name !== 'P3');
    const out3 = applyBoardOps(noP3, planProposal(noP3, source, input('Slow git suites', { priority: 'P3' })).ops, { author: 'agent:a1', newId });
    expect(out3.board.cards.find((c) => c.id === out3.results[0]!.cardId)!.props).toEqual({});
    expect(out3.board.properties.find((p) => p.name === 'Priority')!.options).toHaveLength(3);
  });

  it('lands in the first column without a role, never the queue, even when the queue comes first', () => {
    const { b, source } = board();
    const queueFirst = structuredClone(b);
    const queue = queueFirst.columns.find((c) => c.id === queueFirst.roles!.queue)!;
    queueFirst.columns = [queue, ...queueFirst.columns.filter((c) => c !== queue)];
    const plan = planProposal(queueFirst, source, input('Slow git suites'));
    expect(plan.kind === 'card' && queueFirst.columns.find((c) => c.id === plan.column)?.name).toBe('Proposed');
    // Every column the queue or done: refused, with a reason the agent can act on.
    const closed = structuredClone(b);
    closed.columns = closed.columns.filter((c) => c.id === closed.roles!.queue || closed.roles!.done!.includes(c.id));
    closed.cards = closed.cards.filter((c) => closed.columns.some((x) => x.id === c.column)).map((c) => ({ ...c, column: closed.roles!.queue! }));
    expect(() => planProposal(closed, closed.cards[0]!.id, input('Slow git suites'))).toThrow(BoardOpError);
  });

  it('refuses when the source card is gone', () => {
    const { b } = board();
    expect(() => planProposal(b, 'c_gone', input('Slow git suites'))).toThrow(/no longer on its board/);
  });

  it('keeps the input within limits', () => {
    expect(ProposeCardInput.safeParse(input('x'.repeat(PROPOSE_CARD_LIMITS.title + 1))).success).toBe(false);
    expect(ProposeCardInput.safeParse({ title: 'Slow suites', why: 'w' }).success).toBe(false);
    expect(ProposeCardInput.safeParse(input('Slow suites', { evidence: 'e'.repeat(PROPOSE_CARD_LIMITS.evidence) })).success).toBe(true);
  });
});

describe('foundOn', () => {
  it('add_card refuses an unknown source; deleting the source drops the link; board_read shows both ends', () => {
    const { b, source } = board();
    expect(() => applyBoardOps(b, [{ op: 'add_card', title: 'x', foundOn: 'c_gone' }], { author: 'user', newId })).toThrow(/No card/);
    const { board: withFound, results } = applyBoardOps(b, planProposal(b, source, input('Slow git suites')).ops, { author: 'agent:a1', newId });
    const found = results[0]!.cardId!;
    expect(boardForAgent(withFound, { cardId: found })).toMatchObject({ foundOn: { id: source, title: 'Budget per card for unattended work' } });
    expect(boardForAgent(withFound, { cardId: source })).toMatchObject({ foundOnTheWay: [{ id: found, title: 'Slow git suites' }] });
    const { board: gone } = applyBoardOps(withFound, [{ op: 'delete_card', cardId: source }], { author: 'user', newId });
    expect(gone.cards.find((c) => c.id === found)!.foundOn).toBeUndefined();
  });
});

describe('the brief', () => {
  it('tells every card agent, Autopilot too, to propose problems it did not cause instead of fixing them here', () => {
    const { b, source } = board();
    const card = b.cards.find((c) => c.id === source)!;
    expect(goalForCard(b, card, { boardId: 'b1', boardTitle: 'Backlog' })).toContain(FOUND_ON_THE_WAY_LINE);
    expect(goalForCard(b, card, { boardId: 'b1', boardTitle: 'Backlog' }, { approvedOnly: true })).toContain('propose_card');
  });
});
