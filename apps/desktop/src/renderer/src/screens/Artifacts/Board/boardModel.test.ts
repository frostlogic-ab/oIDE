import { describe, expect, it } from 'vitest';
import { applyBoardOps, defaultBoard } from '@oide/protocol';
import { approvalsAfterUserMove, approvalText, blockerCandidates, CRITERIA_LINE, cardChips, cardsByColumn, dropIndex, filterCards, goalForCard, roleOfColumn, setRoleOp, typeChangeLoss, withAcceptanceCriteria } from './boardModel';

function sample() {
  let n = 0;
  const newId = (p: string) => `${p}_${++n}`;
  const { board } = applyBoardOps(
    defaultBoard(newId),
    [
      { op: 'add_property', name: 'Due', type: 'date' },
      { op: 'add_property', name: 'Notes', type: 'text', showOnCard: false },
      { op: 'add_card', title: 'Fix login', column: 'Approved', props: { Priority: 'P1', Type: 'Fix', Due: '2026-12-01', Notes: 'secret' }, body: 'Users are logged out on reload.' },
      { op: 'add_card', title: 'Dark mode', props: { Priority: 'P3' } },
    ],
    { author: 'user', newId },
  );
  return board;
}

describe('board helpers', () => {
  it('cardChips: shown properties in order, option colours, plain chips for other types', () => {
    const b = sample();
    const chips = cardChips(b, b.cards[0]!);
    expect(chips.map((c) => c.label)).toEqual(['P1', 'Fix', '2026-12-01']);
    expect(chips[0]).toMatchObject({ color: 'orange', title: 'Priority: P1' });
    expect(chips[2]!.color).toBeUndefined();
  });

  it('cardsByColumn and filterCards (title, body and property values)', () => {
    const b = sample();
    const by = cardsByColumn(b);
    expect(by.get(b.columns[1]!.id)!.map((c) => c.title)).toEqual(['Fix login']);
    expect(filterCards(b, 'reload').map((c) => c.title)).toEqual(['Fix login']);
    expect(filterCards(b, 'p3').map((c) => c.title)).toEqual(['Dark mode']);
    expect(filterCards(b, '  ')).toHaveLength(2);
  });

  it('goalForCard: the ticket, then how to keep the card up to date on the board', () => {
    const b = sample();
    const goal = goalForCard(b, b.cards[0]!, { boardId: 'art-b', boardTitle: 'Backlog' });
    expect(goal).toMatch(/^# Fix login/);
    expect(goal).toContain('Priority: P1 · Type: Fix · Due: 2026-12-01 · Notes: secret');
    expect(goal).toContain('Users are logged out on reload.');
    expect(goal).toContain('board id art-b, card id');
    expect(goal).toContain('move the card to "In progress"');
    expect(goal).toContain('move it to "In review"');
    // Neither CLI's prefix: the goal is written before Claude Code or Antigravity is picked.
    expect(goal).toContain("oIDE's board_read tool");
    expect(goal).not.toMatch(/mcp__oide__|mcp_oide_/);
  });

  it('goalForCard: the roles name the columns first, then names like In progress and In review', () => {
    const b = applyBoardOps(
      sample(),
      [
        { op: 'add_column', name: 'Building' },
        { op: 'add_column', name: 'Checking' },
      ],
      { author: 'user' },
    ).board;
    const withRoles = applyBoardOps(b, [{ op: 'set_roles', inProgress: 'Building', inReview: 'Checking' }], { author: 'user' }).board;
    const goal = goalForCard(withRoles, withRoles.cards[0]!, { boardId: 'art-b', boardTitle: 'Backlog' });
    expect(goal).toContain('move the card to "Building"');
    expect(goal).toContain('move it to "Checking"');
    // Without roles, the name patterns.
    const { roles: _r, ...old } = b;
    void _r;
    const fallback = goalForCard(old as typeof b, b.cards[0]!, { boardId: 'art-b', boardTitle: 'Backlog' });
    expect(fallback).toContain('move the card to "In progress"');
    expect(fallback).toContain('move it to "In review"');
  });

  it('roles in Board settings: the role of a column and the set_roles op that changes it', () => {
    const b = sample();
    const [proposed, approved, , , shipped] = b.columns.map((c) => c.id);
    expect(roleOfColumn(b, approved!)).toBe('queue');
    expect(roleOfColumn(b, proposed!)).toBeNull();
    expect(setRoleOp(b, proposed!, 'queue')).toEqual({ op: 'set_roles', queue: proposed });
    expect(setRoleOp(b, approved!, 'done')).toEqual({ op: 'set_roles', queue: null, done: [...b.roles!.done!, approved] });
    expect(setRoleOp(b, shipped!, null)).toEqual({ op: 'set_roles', done: b.roles!.done!.filter((x) => x !== shipped) });
    expect(setRoleOp(b, shipped!, 'inReview')).toEqual({ op: 'set_roles', done: b.roles!.done!.filter((x) => x !== shipped), inReview: shipped });
    // A board without roles.done: its done-looking columns show as Done and stay Done when another is added.
    const { roles: _r, ...old } = b;
    void _r;
    const legacy = old as typeof b;
    expect(roleOfColumn(legacy, shipped!)).toBe('done');
    expect(setRoleOp(legacy, approved!, 'done')).toEqual({ op: 'set_roles', done: [...b.roles!.done!, approved] });
    // Every one of them applies.
    for (const op of [setRoleOp(b, proposed!, 'queue'), setRoleOp(b, approved!, 'done'), setRoleOp(b, shipped!, 'inReview')]) expect(() => applyBoardOps(b, [op], { author: 'user' })).not.toThrow();
  });

  it('blockerCandidates: other cards by title, never itself, a blocker it has, or a card that waits for it', () => {
    const b0 = applyBoardOps(sample(), [{ op: 'add_card', title: 'Schema' }, { op: 'add_card', title: 'API' }], { author: 'user' }).board;
    const [fix, dark, schema, api] = b0.cards.map((c) => c.id) as [string, string, string, string];
    const b = applyBoardOps(b0, [{ op: 'update_card', cardId: api, blockedBy: [fix] }, { op: 'update_card', cardId: dark, blockedBy: [api] }, { op: 'update_card', cardId: fix, blockedBy: [schema] }], { author: 'user' }).board;
    const card = b.cards.find((c) => c.id === fix)!;
    expect(blockerCandidates(b, card, '').map((c) => c.title)).toEqual([]);
    const free = b.cards.find((c) => c.id === schema)!;
    expect(blockerCandidates(b, free, '').map((c) => c.title)).toEqual([]);
    const darkCard = b.cards.find((c) => c.id === dark)!;
    expect(blockerCandidates(b, darkCard, 'sch').map((c) => c.title)).toEqual(['Schema']);
    expect(blockerCandidates(b, darkCard, '').map((c) => c.title)).toEqual(['Fix login', 'Schema']);
  });

  it('approvals after the user moves cards: into the queue approves, out of it drops', () => {
    const b = sample();
    const [fix, dark] = b.cards.map((c) => c.id) as [string, string];
    const out = applyBoardOps(b, [{ op: 'move_card', cardId: dark, column: 'Approved' }, { op: 'move_card', cardId: fix, column: 'Proposed' }], { author: 'user' });
    expect(approvalsAfterUserMove({ [fix]: { at: 1, state: 'approved' } }, out.board, out.moves, 5)).toEqual({ [dark]: { at: 5, state: 'approved' } });
    expect(approvalText(undefined, String)).toBe('Not approved by a person');
    expect(approvalText({ at: 7, state: 'approved' }, (t) => `day ${t}`)).toBe('Approved by you · day 7');
    expect(approvalText({ at: 7, state: 'changed' }, String)).toBe('Changed since you approved it');
  });

  it('goalForCard: one line after the ticket when the card has acceptance criteria, none otherwise', () => {
    const b = sample();
    const ids = { boardId: 'art-b', boardTitle: 'Backlog' };
    expect(goalForCard(b, b.cards[0]!, ids)).not.toContain(CRITERIA_LINE);
    const card = { ...b.cards[0]!, body: 'Users are logged out on reload.\n\n## Acceptance criteria\n\n- [ ] Reload keeps the session' };
    expect(goalForCard(b, card, ids)).toContain(`- [ ] Reload keeps the session\n\n${CRITERIA_LINE}\n\n---\n`);
    // A heading just added with the button, with no item written yet, is not criteria.
    const empty = { ...card, body: 'Body\n\n## Acceptance criteria\n\n- [ ] ' };
    expect(goalForCard(b, empty, ids)).not.toContain(CRITERIA_LINE);
  });

  it('withAcceptanceCriteria: appends the heading and an empty item once', () => {
    const once = withAcceptanceCriteria('Users are logged out.\n\n');
    expect(once.body).toBe('Users are logged out.\n\n## Acceptance criteria\n\n- [ ] ');
    expect(once.cursor).toBe(once.body.length);
    expect(withAcceptanceCriteria(once.body)).toEqual({ body: once.body, cursor: once.body.length });
    expect(withAcceptanceCriteria('').body).toBe('## Acceptance criteria\n\n- [ ] ');
    // A heading inside a code fence is an example, not the card's criteria.
    expect(withAcceptanceCriteria('```\n## Acceptance criteria\n```').body).toContain('```\n\n## Acceptance criteria\n\n- [ ] ');
  });

  it('typeChangeLoss counts the cards a type change would clear', () => {
    const b = sample();
    const priority = b.properties.find((p) => p.name === 'Priority')!;
    expect(typeChangeLoss(b, priority.id, 'multi_select')).toBe(0);
    expect(typeChangeLoss(b, priority.id, 'text')).toBe(0);
    expect(typeChangeLoss(b, priority.id, 'checkbox')).toBe(2);
  });

  it('dropIndex: before the first card whose middle is below the pointer', () => {
    const boxes = [
      { top: 0, height: 40 },
      { top: 50, height: 40 },
    ];
    expect(dropIndex(10, boxes)).toBe(0);
    expect(dropIndex(30, boxes)).toBe(1);
    expect(dropIndex(80, boxes)).toBe(2);
    expect(dropIndex(5, [])).toBe(0);
  });
});
