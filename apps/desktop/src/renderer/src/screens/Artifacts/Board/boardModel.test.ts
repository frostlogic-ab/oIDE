import { describe, expect, it } from 'vitest';
import { applyBoardOps, boardHasWorkRoles, CRITERIA_LINE, defaultBoard, FOUND_ON_THE_WAY_LINE, goalForCard } from '@oide/protocol';
import { approvalsAfterUserMove, approvalText, blockerCandidates, cardChips, cardsByColumn, commentAuthorLabel, diffLines, dropIndex, filterCards, roleOfColumn, setRoleOp, triageChanges, triageStateOf, typeChangeLoss, withAcceptanceCriteria } from './boardModel';
import { foldDiff } from './CardPanel';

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

  it('filterCards matches every word in any order, across title, body and properties', () => {
    let n = 0;
    const newId = (p: string) => `${p}_${++n}`;
    const { board } = applyBoardOps(
      defaultBoard(newId),
      [
        { op: 'add_card', title: 'Flaky checks: hold the gate', props: { Priority: 'P2' } },
        { op: 'add_card', title: 'Gate the release', body: 'Nothing flaky here? It is.' },
        { op: 'add_card', title: 'Dark mode' },
      ],
      { author: 'user', newId },
    );
    expect(filterCards(board, 'gate flaky').map((c) => c.title)).toEqual(['Flaky checks: hold the gate', 'Gate the release']);
    expect(filterCards(board, 'gate p2').map((c) => c.title)).toEqual(['Flaky checks: hold the gate']);
    expect(filterCards(board, 'gate billing')).toEqual([]);
  });

  it('goalForCard: the ticket, then how to read the card; on a board with roles nothing about moving it', () => {
    const b = sample();
    const goal = goalForCard(b, b.cards[0]!, { boardId: 'art-b', boardTitle: 'Backlog' });
    expect(goal).toMatch(/^# Fix login/);
    expect(goal).toContain('Priority: P1 · Type: Fix · Due: 2026-12-01 · Notes: secret');
    expect(goal).toContain('Users are logged out on reload.');
    expect(goal).toContain('board id art-b, card id');
    // Neither CLI's prefix: the goal is written before Claude Code or Antigravity is picked.
    expect(goal).toContain("oIDE's board_read tool");
    expect(goal).not.toMatch(/mcp__oide__|mcp_oide_/);
    // The default board has roles: main moves the card and comments (Cards follow their agents).
    expect(boardHasWorkRoles(b)).toBe(true);
    expect(goal).not.toContain('board_update');
    expect(goal).not.toContain('move the card');
    expect(goal).not.toContain('add_comment');
    expect(goal.split('\n---\n')[1]).toBe(`This task is a ticket on the oIDE kanban board "Backlog" (board id art-b, card id ${b.cards[0]!.id}). Read the card in full with oIDE's board_read tool {"id":"art-b","cardId":"${b.cards[0]!.id}"}.
${FOUND_ON_THE_WAY_LINE}`);
  });

  it('goalForCard: a board without roles keeps asking the agent to move the card (columns named like In progress and In review)', () => {
    const b = sample();
    const { roles: _r, ...old } = b;
    void _r;
    const legacy = old as typeof b;
    expect(boardHasWorkRoles(legacy)).toBe(false);
    const fallback = goalForCard(legacy, b.cards[0]!, { boardId: 'art-b', boardTitle: 'Backlog' });
    expect(fallback).toContain('move the card to "In progress"');
    expect(fallback).toContain('move it to "In review"');
    expect(fallback).toContain('add a comment on the card (op add_comment)');
    // Only a queue role: no work roles, so still the old text.
    const queueOnly = { ...legacy, roles: { queue: b.columns[1]!.id } };
    expect(boardHasWorkRoles(queueOnly)).toBe(false);
    expect(goalForCard(queueOnly, b.cards[0]!, { boardId: 'art-b', boardTitle: 'Backlog' })).toContain('move the card to "In progress"');
    // No column looks like one: the generic line.
    const plain = applyBoardOps(legacy, [{ op: 'update_column', column: 'In progress', name: 'Building' }, { op: 'update_column', column: 'In review', name: 'Checking' }], { author: 'user' }).board;
    const generic = goalForCard(plain, plain.cards[0]!, { boardId: 'art-b', boardTitle: 'Backlog' });
    expect(generic).toContain('the column that means work is in progress');
    expect(generic).not.toContain('when you submit for review');
  });

  it('goalForCard approvedOnly (Autopilot): title and body only; no move lines with roles, columns by id without', () => {
    const b = sample();
    const card = b.cards[0]!;
    const ids = { boardId: 'art-b', boardTitle: 'Backlog' };
    const goal = goalForCard(b, card, ids, { approvedOnly: true });
    expect(goal).toContain('Users are logged out on reload.');
    expect(goal).not.toContain('Priority: P1');
    expect(goal).not.toContain('board_update');
    expect(goal).not.toContain('Backlog');
    const { roles: _r, ...old } = b;
    void _r;
    const legacy = goalForCard(old as typeof b, card, ids, { approvedOnly: true });
    expect(legacy).toContain(`move the card to the column with id ${b.columns.find((c) => c.name === 'In progress')!.id}`);
    expect(legacy).not.toContain('"In progress"');
  });

  it('commentAuthorLabel: You, oIDE, the agent by its live title or the name it had', () => {
    const titles: Record<string, string> = { a1: 'Fix login (live)' };
    const t = (id: string) => titles[id];
    expect(commentAuthorLabel('user', undefined, t)).toBe('You');
    expect(commentAuthorLabel('oide', 'oIDE', t)).toBe('oIDE');
    expect(commentAuthorLabel('oide', undefined, t)).toBe('oIDE');
    expect(commentAuthorLabel('agent:a1', 'Fix login', t)).toBe('Fix login (live)');
    expect(commentAuthorLabel('agent:gone', 'Old title', t)).toBe('Old title');
    expect(commentAuthorLabel('agent:gone', undefined, t)).toBe('An agent');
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
    // Fix main on its own: oIDE's fixer card, approved by the person's setting (ADR 0037 amendment 2026-12-07).
    expect(approvalText({ at: 7, state: 'approved', by: 'setting' }, String)).toBe('Approved by setting: Fix main on its own');
    expect(approvalText({ at: 7, state: 'changed', by: 'setting' }, String)).toBe('Changed since oIDE wrote it: approve it yourself');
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

describe('triage on the board (ADR 0057)', () => {
  it('triageStateOf: pending, ready or needs_person only on an approved card while triage is on', () => {
    expect(triageStateOf({ at: 1, state: 'approved' }, true)).toBe('pending');
    expect(triageStateOf({ at: 1, state: 'approved', triage: { at: 2, verdict: 'needs_person', approvedVersion: 3 } }, true)).toBe('needs_person');
    expect(triageStateOf({ at: 1, state: 'approved', triage: { at: 2, approvedVersion: 3 } }, true)).toBe('pending');
    expect(triageStateOf({ at: 1, state: 'changed' }, true)).toBeUndefined();
    expect(triageStateOf({ at: 1, state: 'approved', by: 'setting' }, true)).toBeUndefined();
    expect(triageStateOf({ at: 1, state: 'approved' }, false)).toBeUndefined();
    expect(triageStateOf(null, true)).toBeUndefined();
  });

  it('diffLines keeps common lines and marks the rest removed or added', () => {
    expect(diffLines('a\nb\nc', 'a\nB\nc\nd')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'added', text: 'B' },
      { kind: 'same', text: 'c' },
      { kind: 'added', text: 'd' },
    ]);
    expect(diffLines('', 'x')).toEqual([{ kind: 'added', text: 'x' }]);
  });

  it('foldDiff folds unchanged runs of two or more lines away from a change', () => {
    const lines = diffLines(['1', '2', '3', '4', '5', '6', '7'].join('\n'), ['1', '2', '3', '4', '5', '6', '7!'].join('\n'));
    expect(foldDiff(lines)).toEqual([{ kind: 'fold', count: 4 }, { kind: 'same', text: '5' }, { kind: 'same', text: '6' }, { kind: 'removed', text: '7' }, { kind: 'added', text: '7!' }]);
    const one = diffLines(['1', '2', '3', '4'].join('\n'), ['1', '2', '3', '4!'].join('\n'));
    expect(foldDiff(one)[0]).toEqual({ kind: 'same', text: '1' });
  });

  it('triageChanges lists title, body and blockers by title, or nothing when they are the same', () => {
    let n = 0;
    const newId = (p: string) => `${p}_${++n}`;
    const b = applyBoardOps(defaultBoard(newId), [{ op: 'add_card', title: 'A', body: 'x' }, { op: 'add_card', title: 'Blocker' }], { author: 'user', newId }).board;
    const [a, blocker] = b.cards as [(typeof b.cards)[0], (typeof b.cards)[0]];
    expect(triageChanges({ board: b, card: a }, { board: b, card: a })).toBeUndefined();
    const after = applyBoardOps(b, [{ op: 'update_card', cardId: a.id, title: 'A, triaged', body: 'x\ny', blockedBy: [blocker.id] }], { author: 'user' }).board;
    expect(triageChanges({ board: b, card: a }, { board: after, card: after.cards[0]! })).toEqual({
      title: { before: 'A', after: 'A, triaged' },
      body: [{ kind: 'same', text: 'x' }, { kind: 'added', text: 'y' }],
      blockers: { added: ['Blocker'], removed: [] },
    });
  });
});
