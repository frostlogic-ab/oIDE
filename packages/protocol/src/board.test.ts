import { describe, expect, it } from 'vitest';
import {
  ACCEPTANCE_CRITERIA_LIMITS,
  acceptanceCriteria,
  hasAcceptanceCriteriaHeading,
  applyBoardOps,
  boardForAgent,
  BOARD_OIDE_AUTHOR,
  BOARD_OIDE_AUTHOR_NAME,
  boardOpsArea,
  blockersOf,
  BoardOpError,
  BoardOps,
  boardDesignLinkActions,
  cardApprovalContent,
  cardContentHash,
  CODE_INDEX_LINE,
  goalForCard,
  newDesignLinks,
  cardsBlockedBy,
  checkBoard,
  defaultBoard,
  describeBoardOps,
  isBlocked,
  isBoardContent,
  parseBoard,
  resolveRoles,
  serializeBoard,
  type BoardOp,
  type KanbanBoard,
} from './board.js';

function ids() {
  let n = 0;
  return (p: string) => `${p}_${++n}`;
}

function setup() {
  const newId = ids();
  const board = defaultBoard(newId);
  let t = 1000;
  const ctx = { author: 'user', newId, now: () => (t += 1) };
  const run = (b: KanbanBoard, ops: BoardOp[], c: Partial<typeof ctx> & { authorName?: string } = {}) => applyBoardOps(b, ops, { ...ctx, ...c });
  return { board, run };
}

const col = (b: KanbanBoard, name: string) => b.columns.find((c) => c.name === name)!;
const prop = (b: KanbanBoard, name: string) => b.properties.find((p) => p.name === name)!;
const inColumn = (b: KanbanBoard, name: string) => b.cards.filter((c) => c.column === col(b, name).id).map((c) => c.title);

describe('kanban boards: the default board', () => {
  it('is a product backlog that parses, with columns, properties and no cards', () => {
    const b = defaultBoard();
    expect(b.columns.map((c) => c.name)).toEqual(['Proposed', 'Approved', 'In progress', 'In review', 'Shipped', "Won't do"]);
    expect(b.properties.map((p) => p.name)).toEqual(['Priority', 'Effort', 'Type']);
    expect(b.cards).toEqual([]);
    expect(parseBoard(serializeBoard(b))).toEqual(b);
    expect(isBoardContent(serializeBoard(b))).toBe(true);
  });
});

describe('kanban boards: card operations', () => {
  it('adds cards (first column by default, by column name, at an index) with properties by name', () => {
    const { board, run } = setup();
    const r = run(board, [
      { op: 'add_card', title: 'A' },
      { op: 'add_card', title: 'B', column: 'in progress', props: { Priority: 'P1', Type: 'Fix' }, body: '# Spec' },
      { op: 'add_card', title: 'C', column: 'Proposed', index: 0 },
    ]);
    expect(inColumn(r.board, 'Proposed')).toEqual(['C', 'A']);
    const b = r.board.cards.find((c) => c.title === 'B')!;
    expect(b.column).toBe(col(r.board, 'In progress').id);
    expect(b.body).toBe('# Spec');
    expect(b.createdBy).toBe('user');
    const priority = prop(r.board, 'Priority');
    expect(b.props[priority.id]).toBe(priority.options!.find((o) => o.name === 'P1')!.id);
    expect(r.results[0]).toMatchObject({ op: 'add_card', cardId: expect.any(String), columnId: col(r.board, 'Proposed').id });
  });

  it('moves cards between and within columns, keeping the others in order', () => {
    const { board, run } = setup();
    const { board: b1, results } = run(board, [
      { op: 'add_card', title: 'A' },
      { op: 'add_card', title: 'B' },
      { op: 'add_card', title: 'C' },
    ]);
    const [a, , c] = results.map((r) => r.cardId!);
    const b2 = run(b1, [{ op: 'move_card', cardId: c!, column: 'Proposed', index: 0 }]).board;
    expect(inColumn(b2, 'Proposed')).toEqual(['C', 'A', 'B']);
    const b3 = run(b2, [{ op: 'move_card', cardId: a!, column: 'Shipped' }]).board;
    expect(inColumn(b3, 'Proposed')).toEqual(['C', 'B']);
    expect(inColumn(b3, 'Shipped')).toEqual(['A']);
    // Index past the end goes to the bottom.
    const b4 = run(b3, [{ op: 'move_card', cardId: c!, column: 'Proposed', index: 99 }]).board;
    expect(inColumn(b4, 'Proposed')).toEqual(['B', 'C']);
  });

  it('updates title, body and properties; null clears; a new option name adds the option', () => {
    const { board, run } = setup();
    const { board: b1, results } = run(board, [{ op: 'add_card', title: 'A', props: { Priority: 'P0' } }]);
    const id = results[0]!.cardId!;
    const b2 = run(b1, [{ op: 'update_card', cardId: id, title: 'A2', body: 'text', props: { Priority: null, Type: 'Research' } }]).board;
    const card = b2.cards[0]!;
    expect(card.title).toBe('A2');
    expect(card.body).toBe('text');
    expect(card.props[prop(b2, 'Priority').id]).toBeUndefined();
    const type = prop(b2, 'Type');
    expect(type.options!.map((o) => o.name)).toContain('Research');
    expect(card.props[type.id]).toBe(type.options!.find((o) => o.name === 'Research')!.id);
  });

  it('checks values against the property type', () => {
    const { board, run } = setup();
    const b = run(board, [
      { op: 'add_property', name: 'Due', type: 'date' },
      { op: 'add_property', name: 'Points', type: 'number' },
      { op: 'add_property', name: 'Blocked', type: 'checkbox' },
      { op: 'add_property', name: 'Gates', type: 'multi_select', options: [{ name: 'CI' }] },
      { op: 'add_card', title: 'A' },
    ]).board;
    const id = b.cards[0]!.id;
    expect(() => run(b, [{ op: 'update_card', cardId: id, props: { Due: 'tomorrow' } }])).toThrow(/YYYY-MM-DD/);
    expect(() => run(b, [{ op: 'update_card', cardId: id, props: { Points: 'lots' } }])).toThrow(/number/);
    expect(() => run(b, [{ op: 'update_card', cardId: id, props: { Blocked: 'yes' } }])).toThrow(/true or false/);
    const ok = run(b, [{ op: 'update_card', cardId: id, props: { Due: '2026-12-01', Points: '3', Blocked: true, Gates: ['CI', 'Field check'] } }]).board;
    const c = ok.cards[0]!;
    expect(c.props[prop(ok, 'Due').id]).toBe('2026-12-01');
    expect(c.props[prop(ok, 'Points').id]).toBe(3);
    expect(c.props[prop(ok, 'Blocked').id]).toBe(true);
    expect(c.props[prop(ok, 'Gates').id]).toHaveLength(2);
    // Unchecking clears the value.
    expect(run(ok, [{ op: 'update_card', cardId: id, props: { Blocked: false } }]).board.cards[0]!.props[prop(ok, 'Blocked').id]).toBeUndefined();
  });

  it('comments carry their author; agents delete only their own', () => {
    const { board, run } = setup();
    const { board: b1, results } = run(board, [{ op: 'add_card', title: 'A' }]);
    const id = results[0]!.cardId!;
    const b2 = run(b1, [{ op: 'add_comment', cardId: id, text: 'Looks good' }]).board;
    const b3 = run(b2, [{ op: 'add_comment', cardId: id, text: 'Done' }], { author: 'agent:a1', authorName: 'Fix login' }).board;
    const [mine, theirs] = b3.cards[0]!.comments;
    expect(mine).toMatchObject({ author: 'user', text: 'Looks good' });
    expect(theirs).toMatchObject({ author: 'agent:a1', authorName: 'Fix login', text: 'Done' });
    expect(() => run(b3, [{ op: 'delete_comment', cardId: id, commentId: mine!.id }], { author: 'agent:a1' })).toThrow(/own comments/);
    expect(run(b3, [{ op: 'delete_comment', cardId: id, commentId: theirs!.id }], { author: 'agent:a1' }).board.cards[0]!.comments).toHaveLength(1);
    expect(run(b3, [{ op: 'delete_comment', cardId: id, commentId: theirs!.id }]).board.cards[0]!.comments).toHaveLength(1);
  });

  it('links agents (newest last, no duplicates) and unlinks them', () => {
    const { board, run } = setup();
    const { board: b1, results } = run(board, [{ op: 'add_card', title: 'A' }]);
    const id = results[0]!.cardId!;
    const b2 = run(b1, [
      { op: 'link_agent', cardId: id, agentId: 'a1' },
      { op: 'link_agent', cardId: id, agentId: 'a2' },
      { op: 'link_agent', cardId: id, agentId: 'a1' },
    ]).board;
    expect(b2.cards[0]!.agents).toEqual(['a2', 'a1']);
    expect(run(b2, [{ op: 'unlink_agent', cardId: id, agentId: 'a2' }]).board.cards[0]!.agents).toEqual(['a1']);
  });

  it('is all or nothing: one bad operation refuses the batch and leaves the board as it was', () => {
    const { board, run } = setup();
    const before = structuredClone(board);
    expect(() => run(board, [{ op: 'add_card', title: 'A' }, { op: 'move_card', cardId: 'c_nope', column: 'Shipped' }])).toThrow(BoardOpError);
    expect(board).toEqual(before);
    expect(() => run(board, [{ op: 'add_card', title: 'A', column: 'Nowhere' }])).toThrow(/No column "Nowhere". Columns: Proposed/);
  });
});

describe('kanban boards: columns and properties', () => {
  it('adds, renames, recolours, moves and deletes columns; names stay unique', () => {
    const { board, run } = setup();
    let b = run(board, [{ op: 'add_column', name: 'Blocked', color: 'red', index: 1 }]).board;
    expect(b.columns.map((c) => c.name).slice(0, 3)).toEqual(['Proposed', 'Blocked', 'Approved']);
    expect(() => run(b, [{ op: 'add_column', name: 'blocked' }])).toThrow(/already a column/);
    b = run(b, [{ op: 'update_column', column: 'Blocked', name: 'On hold', color: 'purple' }]).board;
    expect(col(b, 'On hold').color).toBe('purple');
    b = run(b, [{ op: 'move_column', column: 'On hold', index: 99 }]).board;
    expect(b.columns.at(-1)!.name).toBe('On hold');
    b = run(b, [{ op: 'delete_column', column: 'On hold' }]).board;
    expect(b.columns.some((c) => c.name === 'On hold')).toBe(false);
  });

  it('refuses to delete a column with cards unless they move, and never the last column', () => {
    const { board, run } = setup();
    const b = run(board, [{ op: 'add_card', title: 'A', column: 'Approved' }]).board;
    expect(() => run(b, [{ op: 'delete_column', column: 'Approved' }])).toThrow(/has 1 card/);
    const moved = run(b, [{ op: 'delete_column', column: 'Approved', moveCardsTo: 'Shipped' }]).board;
    expect(inColumn(moved, 'Shipped')).toEqual(['A']);
    let one = board;
    for (const c of board.columns.slice(1)) one = run(one, [{ op: 'delete_column', column: c.id }]).board;
    expect(() => run(one, [{ op: 'delete_column', column: one.columns[0]!.id }])).toThrow(/at least one column/);
  });

  it('deleting a property or an option clears its values on every card', () => {
    const { board, run } = setup();
    const b = run(board, [
      { op: 'add_property', name: 'Gates', type: 'multi_select', options: [{ name: 'CI', color: 'gray' }, { name: 'Field' }] },
      { op: 'add_card', title: 'A', props: { Priority: 'P1', Gates: ['CI', 'Field'] } },
      { op: 'add_card', title: 'B', props: { Gates: ['CI'] } },
    ]).board;
    const gates = prop(b, 'Gates');
    const noCi = run(b, [{ op: 'delete_option', property: 'Gates', option: 'CI' }]).board;
    expect(noCi.cards[0]!.props[gates.id]).toHaveLength(1);
    expect(noCi.cards[1]!.props[gates.id]).toBeUndefined();
    const noPriority = run(b, [{ op: 'delete_property', property: 'Priority' }]).board;
    expect(noPriority.properties.map((p) => p.name)).not.toContain('Priority');
    expect(() => checkBoard(noPriority)).not.toThrow();
  });

  it('options: add, rename, recolour; only select properties have them', () => {
    const { board, run } = setup();
    let b = run(board, [{ op: 'add_option', property: 'Effort', name: 'XL', color: 'red' }]).board;
    expect(prop(b, 'Effort').options!.at(-1)).toMatchObject({ name: 'XL', color: 'red' });
    b = run(b, [{ op: 'update_option', property: 'Effort', option: 'XL', name: 'Huge', color: 'pink' }]).board;
    expect(prop(b, 'Effort').options!.at(-1)).toMatchObject({ name: 'Huge', color: 'pink' });
    const t = run(b, [{ op: 'add_property', name: 'Notes', type: 'text' }]).board;
    expect(() => run(t, [{ op: 'add_option', property: 'Notes', name: 'x' }])).toThrow(/not a select/);
    expect(() => run(t, [{ op: 'add_property', name: 'Owner', type: 'text', options: [{ name: 'x' }] }])).toThrow(/Only select/);
    const moved = run(t, [{ op: 'move_property', property: 'Notes', index: 0 }, { op: 'update_property', property: 'Notes', name: 'Remarks', showOnCard: false }]).board;
    expect(moved.properties[0]).toMatchObject({ name: 'Remarks', showOnCard: false });
  });
});

describe('kanban boards: changing a property type', () => {
  it('select ↔ multi-select keep options; text becomes options; select becomes text; what cannot convert is cleared', () => {
    const { board, run } = setup();
    let b = run(board, [
      { op: 'add_property', name: 'Owner', type: 'text' },
      { op: 'add_card', title: 'A', props: { Priority: 'P1', Owner: 'Ana' } },
      { op: 'add_card', title: 'B', props: { Owner: 'Ben' } },
    ]).board;
    b = run(b, [{ op: 'update_property', property: 'Priority', type: 'multi_select' }]).board;
    const pri = prop(b, 'Priority');
    expect(pri.type).toBe('multi_select');
    expect(b.cards[0]!.props[pri.id]).toEqual([pri.options!.find((o) => o.name === 'P1')!.id]);
    b = run(b, [{ op: 'update_property', property: 'Owner', type: 'select' }]).board;
    const owner = prop(b, 'Owner');
    expect(owner.options!.map((o) => o.name)).toEqual(['Ana', 'Ben']);
    expect(b.cards[1]!.props[owner.id]).toBe(owner.options![1]!.id);
    b = run(b, [{ op: 'update_property', property: 'Priority', type: 'text' }]).board;
    expect(prop(b, 'Priority').options).toBeUndefined();
    expect(b.cards[0]!.props[pri.id]).toBe('P1');
    b = run(b, [{ op: 'update_property', property: 'Priority', type: 'number' }]).board;
    expect(b.cards[0]!.props[pri.id]).toBeUndefined();
    expect(() => checkBoard(b)).not.toThrow();
  });

  it('a stale or stand-in option id is refused, never turned into an option name', () => {
    const { board, run } = setup();
    const b = run(board, [{ op: 'add_card', title: 'A' }]).board;
    expect(() => run(b, [{ op: 'update_card', cardId: b.cards[0]!.id, props: { Type: 'o_k3j9x0a2mq' } }])).toThrow(/no option o_k3j9x0a2mq/);
    expect(prop(b, 'Type').options!.map((o) => o.name)).not.toContain('o_k3j9x0a2mq');
  });
});

describe('kanban boards: parsing and integrity', () => {
  it('refuses ids that name object machinery (__proto__, constructor, prototype)', () => {
    const b = defaultBoard();
    const evil = { ...b, properties: [...b.properties, { id: '__proto__', name: 'Evil', type: 'text', showOnCard: true }] };
    expect(() => parseBoard(JSON.stringify(evil))).toThrow(/reserved/);
    expect(BoardOps.safeParse([{ op: 'move_card', cardId: 'constructor', column: 'x' }]).success).toBe(false);
  });

  it('refuses files that are not oIDE boards, with a reason', () => {
    expect(() => parseBoard('not json')).toThrow(/must be JSON/);
    expect(() => parseBoard('{"type":"excalidraw"}')).toThrow(/Not an oIDE board/);
    const b = defaultBoard();
    const dupe = { ...b, cards: [{ id: 'c1', title: 'A', column: 'nope', props: {}, body: '', comments: [], agents: [], createdAt: 1, updatedAt: 1 }] };
    expect(() => parseBoard(JSON.stringify(dupe))).toThrow(/unknown column/);
    const badValue = { ...b, cards: [{ id: 'c1', title: 'A', column: b.columns[0]!.id, props: { [b.properties[0]!.id]: 'o_unknown' }, body: '', comments: [], agents: [], createdAt: 1, updatedAt: 1 }] };
    expect(() => parseBoard(JSON.stringify(badValue))).toThrow(/not a valid select value/);
    const sameName = { ...b, columns: [...b.columns, { id: 'col_x', name: 'proposed', color: 'gray' }] };
    expect(() => parseBoard(JSON.stringify(sameName))).toThrow(/Two columns/);
  });

  it('the operation schema refuses unknown operations and empty batches', () => {
    expect(BoardOps.safeParse([]).success).toBe(false);
    expect(BoardOps.safeParse([{ op: 'drop_table' }]).success).toBe(false);
    expect(BoardOps.safeParse([{ op: 'add_card', title: '  ' }]).success).toBe(false);
    expect(BoardOps.safeParse([{ op: 'link_agent', cardId: 'c1', agentId: '../x' }]).success).toBe(false);
  });
});

describe('kanban boards: for agents, history and telemetry', () => {
  it('boardForAgent shows names, not ids; one card in full with its body and comments', () => {
    const { board, run } = setup();
    const { board: b, results } = run(board, [
      { op: 'add_card', title: 'A', column: 'Approved', props: { Priority: 'P2', Effort: 'M' }, body: 'spec' },
      { op: 'add_card', title: 'B' },
    ]);
    const id = results[0]!.cardId!;
    const withComment = run(b, [{ op: 'add_comment', cardId: id, text: 'hi' }]).board;
    const all = boardForAgent(withComment) as { cards: Array<Record<string, unknown>>; columns: Array<{ name: string; cards: number }> };
    expect(all.cards[0]).toMatchObject({ id, title: 'A', column: 'Approved', props: { Priority: 'P2', Effort: 'M' }, bodyChars: 4, comments: 1 });
    expect(all.columns.find((c) => c.name === 'Approved')!.cards).toBe(1);
    const one = boardForAgent(withComment, { cardId: id }) as Record<string, unknown>;
    expect(one).toMatchObject({ title: 'A', body: 'spec', comments: [expect.objectContaining({ text: 'hi', author: 'user' })] });
    expect((boardForAgent(withComment, { column: 'Proposed' }) as { cards: unknown[] }).cards).toHaveLength(1);
    // A comment oIDE wrote when the card followed its agent reads as oIDE.
    const byOide = applyBoardOps(withComment, [{ op: 'add_comment', cardId: id, text: 'Merged' }], { author: BOARD_OIDE_AUTHOR, authorName: BOARD_OIDE_AUTHOR_NAME }).board;
    expect((boardForAgent(byOide, { cardId: id }) as { comments: Array<{ author: string }> }).comments.map((m) => m.author)).toEqual(['user', 'oIDE']);
  });

  it('describes a batch for the version history', () => {
    const { board, run } = setup();
    const first = run(board, [{ op: 'add_card', title: 'Fix login' }]);
    const ops: BoardOp[] = [{ op: 'move_card', cardId: first.results[0]!.cardId!, column: 'In review' }];
    const second = run(first.board, ops);
    expect(describeBoardOps(first.board, second.board, ops, second.results)).toBe('Moved "Fix login" to In review');
    expect(describeBoardOps(board, first.board, [{ op: 'add_card', title: 'Fix login' }], first.results)).toBe('Added "Fix login" to Proposed');
  });

  it('boardOpsArea names what a batch is about, never its content', () => {
    expect(boardOpsArea([{ op: 'move_card', cardId: 'c1', column: 'x' }])).toBe('cards');
    expect(boardOpsArea([{ op: 'add_comment', cardId: 'c1', text: 'x' }])).toBe('comments');
    expect(boardOpsArea([{ op: 'add_column', name: 'x' }])).toBe('columns');
    expect(boardOpsArea([{ op: 'add_option', property: 'p', name: 'x' }])).toBe('properties');
    expect(boardOpsArea([{ op: 'link_agent', cardId: 'c1', agentId: 'a1' }])).toBe('agent_link');
    expect(boardOpsArea([{ op: 'add_column', name: 'x' }, { op: 'move_card', cardId: 'c1', column: 'x' }])).toBe('mixed');
  });
});

describe('acceptanceCriteria', () => {
  it('returns the items of - [ ], - [x] and plain - lists under the heading, and nothing else', () => {
    const md = [
      '# Title',
      'Intro text.',
      '- not a criterion',
      '## Acceptance criteria',
      '',
      '- [ ] First thing works',
      '- [x] Second thing works',
      '- Third thing works',
      '',
      '## Tests',
      '- not a criterion either',
    ].join('\n');
    expect(acceptanceCriteria(md)).toEqual(['First thing works', 'Second thing works', 'Third thing works']);
  });

  it('matches any heading level and any case, and stops at the end of the text', () => {
    expect(acceptanceCriteria('#### ACCEPTANCE CRITERIA\n* [X] One\n+ Two\n1. Three')).toEqual(['One', 'Two', 'Three']);
    expect(acceptanceCriteria('## Acceptance criteria:\n- One')).toEqual(['One']);
  });

  it('ignores a heading and items inside a code fence', () => {
    const fenced = '```md\n## Acceptance criteria\n- [ ] fenced\n```\n- outside';
    expect(acceptanceCriteria(fenced)).toEqual([]);
    expect(hasAcceptanceCriteriaHeading(fenced)).toBe(false);
    const inside = '## Acceptance criteria\n- real\n~~~\n- fenced item\n~~~\n- also real';
    expect(acceptanceCriteria(inside)).toEqual(['real', 'also real']);
  });

  it('ends the list at a paragraph or a thematic break after it (a goal\'s latest comments are not criteria)', () => {
    expect(acceptanceCriteria('## Acceptance criteria\n- [ ] One\n\nLatest comments:\n- User: please hurry')).toEqual(['One']);
    expect(acceptanceCriteria('## Acceptance criteria\n- [ ] One\n\n---\n- When you start, move the card')).toEqual(['One']);
  });

  it('joins continuation lines, skips empty items and an introduction', () => {
    const md = '## Acceptance criteria\n\nSome words first.\n- [ ] Long criterion\n  that wraps\n  - with a detail\n- [ ]\n-\n- Last';
    expect(acceptanceCriteria(md)).toEqual(['Long criterion that wraps with a detail', 'Last']);
  });

  it('returns nothing without the heading, and takes the first heading only', () => {
    expect(acceptanceCriteria('- [ ] a\n- [ ] b')).toEqual([]);
    expect(acceptanceCriteria('## Acceptance criteria\n- a\n## Acceptance criteria\n- b')).toEqual(['a']);
    expect(acceptanceCriteria('## Acceptance criteria and more\n- a')).toEqual([]);
  });

  it('caps the list at 30 items of 500 characters', () => {
    const md = `## Acceptance criteria\n${Array.from({ length: 40 }, (_, i) => `- item ${i} ${'x'.repeat(600)}`).join('\n')}`;
    const items = acceptanceCriteria(md);
    expect(items).toHaveLength(ACCEPTANCE_CRITERIA_LIMITS.items);
    expect(items.every((s) => s.length <= ACCEPTANCE_CRITERIA_LIMITS.item)).toBe(true);
    expect(items[0]!.endsWith('…')).toBe(true);
  });

  it('knows an empty heading is a heading', () => {
    expect(hasAcceptanceCriteriaHeading('Body\n\n## Acceptance criteria\n\n- [ ] ')).toBe(true);
    expect(hasAcceptanceCriteriaHeading('Body')).toBe(false);
  });
});

describe('kanban boards: column roles', () => {
  it('a new board has the default roles; a board without roles or blockers still parses and saves', () => {
    const b = defaultBoard(ids());
    expect(b.roles).toEqual({ queue: col(b, 'Approved').id, inProgress: col(b, 'In progress').id, inReview: col(b, 'In review').id, done: [col(b, 'Shipped').id, col(b, "Won't do").id] });
    const { roles: _r, ...old } = b;
    void _r;
    const parsed = parseBoard(serializeBoard(old as KanbanBoard));
    expect(parsed.roles).toBeUndefined();
    const out = applyBoardOps(parsed, [{ op: 'add_card', title: 'A' }], { author: 'user' });
    expect(out.board.roles).toBeUndefined();
    expect(out.board.cards[0]!.blockedBy).toBeUndefined();
  });

  it('a board without roles has no queue; in progress and in review fall back to names; done falls back only without roles', () => {
    const b = defaultBoard(ids());
    const { roles: _r, ...rest } = b;
    void _r;
    const old = rest as KanbanBoard;
    expect(resolveRoles(old)).toEqual({ inProgress: col(b, 'In progress').id, inReview: col(b, 'In review').id, done: [col(b, 'Shipped').id, col(b, "Won't do").id] });
    // Roles set without Done keep the name fallback (setting only a queue must not block every card); done: [] means none.
    expect(resolveRoles({ ...old, roles: {} }).done).toEqual([col(b, 'Shipped').id, col(b, "Won't do").id]);
    expect(resolveRoles({ ...old, roles: { done: [] } }).done).toEqual([]);
  });

  it('set_roles sets, clears and replaces roles by name or id; deleting a column drops its role', () => {
    const { board, run } = setup();
    let b = run(board, [{ op: 'set_roles', queue: 'proposed', inReview: null, done: ['Shipped'] }]).board;
    expect(b.roles).toEqual({ queue: col(b, 'Proposed').id, inProgress: col(b, 'In progress').id, done: [col(b, 'Shipped').id] });
    b = run(b, [{ op: 'delete_column', column: 'Proposed' }]).board;
    expect(b.roles?.queue).toBeUndefined();
    b = run(b, [{ op: 'delete_column', column: 'Shipped' }]).board;
    expect(b.roles?.done).toEqual([]);
    expect(() => run(b, [{ op: 'set_roles', queue: 'Nowhere' }])).toThrow(/No column "Nowhere"/);
  });

  it('a column has one role (except done, which may name several)', () => {
    const { board, run } = setup();
    expect(() => run(board, [{ op: 'set_roles', inProgress: 'Approved' }])).toThrow(/one role/);
    expect(() => run(board, [{ op: 'set_roles', done: ['Shipped', 'Approved'] }])).toThrow(/one role/);
    const ok = run(board, [{ op: 'set_roles', queue: null, inProgress: 'Approved' }]).board;
    expect(ok.roles?.inProgress).toBe(col(ok, 'Approved').id);
  });

  it('a file is mended when read: unknown or repeated blockers, loops and roles on unknown columns (a git merge)', () => {
    const b = defaultBoard(ids());
    const card = (id: string, blockedBy: string[]) => ({ id, title: id, column: b.columns[0]!.id, props: {}, body: '', comments: [], agents: [], createdAt: 1, updatedAt: 1, blockedBy });
    const merged = {
      ...b,
      roles: { ...b.roles, queue: 'col_gone', inProgress: b.roles!.inReview },
      cards: [card('c_a', ['c_b', 'c_gone', 'c_a', 'c_b']), card('c_b', ['c_c']), card('c_c', ['c_a'])],
    };
    const read = parseBoard(JSON.stringify(merged));
    expect(read.roles?.queue).toBeUndefined();
    expect(read.roles?.inProgress).toBe(b.roles!.inReview);
    expect(read.roles?.inReview).toBeUndefined();
    expect(read.cards[0]!.blockedBy).toEqual(['c_b']);
    // The loop a → b → c → a is broken at the edge that closes it.
    expect(read.cards[2]!.blockedBy).toBeUndefined();
    expect(() => checkBoard(read)).not.toThrow();
    // Operations stay strict.
    expect(() => checkBoard(merged as KanbanBoard)).toThrow();
    // A file with a repeated card id and a loop is refused, never stuck mending it.
    const twice = { ...b, cards: [card('c_a', ['c_b']), card('c_b', ['c_a']), card('c_a', ['c_b'])] };
    expect(() => parseBoard(JSON.stringify(twice))).toThrow(/used twice|loop/);
  });

  it('mending a crafted file is linear: 2000 cards in groups that all wait for each other', () => {
    const b = defaultBoard(ids());
    const cards = Array.from({ length: 2000 }, (_, i) => {
      const g = Math.floor(i / 20) * 20;
      return { id: `c_${i}`, title: `${i}`, column: b.columns[0]!.id, props: {}, body: '', comments: [], agents: [], createdAt: 1, updatedAt: 1, blockedBy: Array.from({ length: 20 }, (_, k) => `c_${g + k}`).filter((x) => x !== `c_${i}`) };
    });
    const t0 = performance.now();
    const read = parseBoard(JSON.stringify({ ...b, cards }));
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(() => checkBoard(read)).not.toThrow();
    expect(read.cards.some((c) => c.blockedBy?.length)).toBe(true);
  });

  it('checkBoard refuses roles that name unknown columns', () => {
    const b = defaultBoard(ids());
    expect(() => checkBoard({ ...b, roles: { queue: 'col_gone' } })).toThrow(/unknown column col_gone/);
    expect(() => checkBoard({ ...b, roles: { done: ['col_gone'] } })).toThrow(/unknown column/);
  });

  it('set_roles is its own telemetry area and says so in the history', () => {
    const { board, run } = setup();
    const ops: BoardOp[] = [{ op: 'set_roles', queue: 'Proposed' }];
    const r = run(board, ops);
    expect(boardOpsArea(ops)).toBe('roles');
    expect(describeBoardOps(board, r.board, ops, r.results)).toBe('Changed the column roles');
  });
});

describe('kanban boards: blocked by', () => {
  const three = () => {
    const s = setup();
    const r = s.run(s.board, [
      { op: 'add_card', title: 'A' },
      { op: 'add_card', title: 'B' },
      { op: 'add_card', title: 'C' },
    ]);
    const [a, b, c] = r.results.map((x) => x.cardId!) as [string, string, string];
    return { ...s, board: r.board, a, b, c };
  };

  it('update_card sets the whole list (deduplicated; [] clears it)', () => {
    const { board, run, a, b, c } = three();
    let next = run(board, [{ op: 'update_card', cardId: c, blockedBy: [a, b, a] }]).board;
    expect(next.cards.find((x) => x.id === c)!.blockedBy).toEqual([a, b]);
    next = run(next, [{ op: 'update_card', cardId: c, blockedBy: [] }]).board;
    expect(next.cards.find((x) => x.id === c)!.blockedBy).toBeUndefined();
  });

  it('refuses unknown ids, a card that blocks itself and loops, with a reason to act on', () => {
    const { board, run, a, b, c } = three();
    expect(() => run(board, [{ op: 'update_card', cardId: a, blockedBy: ['c_nope'] }])).toThrow(/No card with id c_nope/);
    expect(() => run(board, [{ op: 'update_card', cardId: a, blockedBy: [a] }])).toThrow(/blocked by itself/);
    const chain = run(board, [
      { op: 'update_card', cardId: b, blockedBy: [a] },
      { op: 'update_card', cardId: c, blockedBy: [b] },
    ]).board;
    expect(() => run(chain, [{ op: 'update_card', cardId: a, blockedBy: [c] }])).toThrow(/would make a loop: "A".*waits for "C".*waits for "B".*waits for "A"/);
    expect(() => checkBoard({ ...board, cards: board.cards.map((x) => (x.id === a ? { ...x, blockedBy: ['c_ghost'] } : x)) })).toThrow(/unknown card c_ghost/);
    expect(() => checkBoard({ ...board, cards: board.cards.map((x) => (x.id === a ? { ...x, blockedBy: [a] } : x)) })).toThrow(/blocked by itself/);
  });

  it('deleting a card removes it from every blockedBy', () => {
    const { board, run, a, b, c } = three();
    let next = run(board, [
      { op: 'update_card', cardId: b, blockedBy: [a] },
      { op: 'update_card', cardId: c, blockedBy: [a, b] },
    ]).board;
    next = run(next, [{ op: 'delete_card', cardId: a }]).board;
    expect(next.cards.find((x) => x.id === b)!.blockedBy).toBeUndefined();
    expect(next.cards.find((x) => x.id === c)!.blockedBy).toEqual([b]);
  });

  it('a card is blocked exactly while one of its blockers is outside the done columns', () => {
    const { board, run, a, b, c } = three();
    let next = run(board, [{ op: 'update_card', cardId: c, blockedBy: [a, b] }]).board;
    const card = () => next.cards.find((x) => x.id === c)!;
    expect(isBlocked(next, card())).toBe(true);
    expect(blockersOf(next, card()).map((x) => x.title)).toEqual(['A', 'B']);
    expect(cardsBlockedBy(next, next.cards.find((x) => x.id === a)!).map((x) => x.title)).toEqual(['C']);
    next = run(next, [{ op: 'move_card', cardId: a, column: 'Shipped' }]).board;
    expect(isBlocked(next, card())).toBe(true);
    next = run(next, [{ op: 'move_card', cardId: b, column: "Won't do" }]).board;
    expect(isBlocked(next, card())).toBe(false);
    next = run(next, [{ op: 'move_card', cardId: b, column: 'In review' }]).board;
    expect(isBlocked(next, card())).toBe(true);
  });

  it('agents read blockers by id and title, whether the card is blocked, and the roles by column name', () => {
    const { board, run, a, c } = three();
    const next = run(board, [{ op: 'update_card', cardId: c, blockedBy: [a] }]).board;
    const all = boardForAgent(next) as { roles: unknown; cards: Array<Record<string, unknown>> };
    expect(all.roles).toEqual({ queue: 'Approved', inProgress: 'In progress', inReview: 'In review', done: ['Shipped', "Won't do"] });
    expect(all.cards.find((x) => x.id === c)).toMatchObject({ blockedBy: [{ id: a, title: 'A' }], blocked: true });
    expect(all.cards.find((x) => x.id === a)).not.toHaveProperty('blocked');
    const one = boardForAgent(next, { cardId: a }) as Record<string, unknown>;
    expect(one.blocks).toEqual([{ id: c, title: 'C' }]);
    expect(JSON.stringify(all)).not.toMatch(/"approved"|approvedAt|contentHash/);
  });

  it('an edit of only the blockers is its own telemetry area', () => {
    expect(boardOpsArea([{ op: 'update_card', cardId: 'c1', blockedBy: [] }])).toBe('blockers');
    expect(boardOpsArea([{ op: 'update_card', cardId: 'c1', blockedBy: [], title: 'x' }])).toBe('cards');
  });

  it('applyBoardOps reports every column change of a card, in order (an add, a move out and back, a column delete)', () => {
    const { board, run } = setup();
    const added = run(board, [{ op: 'add_card', title: 'A', column: 'Approved' }]);
    const id = added.results[0]!.cardId!;
    expect(added.moves).toEqual([{ cardId: id, from: null, to: col(board, 'Approved').id }]);
    const out = run(added.board, [
      { op: 'move_card', cardId: id, column: 'Proposed' },
      { op: 'move_card', cardId: id, column: 'Approved' },
      { op: 'move_card', cardId: id, column: 'Approved', index: 0 },
      { op: 'delete_column', column: 'Approved', moveCardsTo: 'In progress' },
    ]);
    expect(out.moves.map((m) => [m.from, m.to])).toEqual([
      [col(board, 'Approved').id, col(board, 'Proposed').id],
      [col(board, 'Proposed').id, col(board, 'Approved').id],
      [col(board, 'Approved').id, col(board, 'In progress').id],
    ]);
  });

  it('the approval content covers the title, body and blockers only', () => {
    const base = { title: 'A', body: 'x', blockedBy: ['c_1'] };
    expect(cardApprovalContent(base)).toBe(cardApprovalContent({ ...base }));
    expect(cardApprovalContent(base)).not.toBe(cardApprovalContent({ ...base, body: 'y' }));
    expect(cardApprovalContent(base)).not.toBe(cardApprovalContent({ ...base, title: 'B' }));
    expect(cardApprovalContent(base)).not.toBe(cardApprovalContent({ ...base, blockedBy: [] }));
    expect(cardApprovalContent({ title: 'A', body: '' })).toBe(cardApprovalContent({ title: 'A', body: '', blockedBy: [] }));
  });
});

describe('kanban boards: sources (GitHub issues)', () => {
  it('set_sources sets the whole list by column name or id; [] removes them', () => {
    const { board, run } = setup();
    let b = run(board, [{ op: 'set_sources', sources: [{ kind: 'github-issues', label: 'oide' }, { kind: 'github-issues', label: 'bug', column: 'proposed' }] }]).board;
    expect(b.sources).toEqual([{ kind: 'github-issues', label: 'oide' }, { kind: 'github-issues', label: 'bug', column: col(b, 'Proposed').id }]);
    b = run(b, [{ op: 'set_sources', sources: [] }]).board;
    expect(b.sources).toBeUndefined();
  });

  it('only the user sets sources: agents and oIDE itself are refused', () => {
    const { board, run } = setup();
    const ops: BoardOp[] = [{ op: 'set_sources', sources: [{ kind: 'github-issues', label: 'oide' }] }];
    expect(() => run(board, ops, { author: 'agent:a1' })).toThrow(/Only the user sets the sources/);
    expect(() => run(board, ops, { author: BOARD_OIDE_AUTHOR })).toThrow(/Only the user/);
  });

  it('a source never imports into the queue, needs a label, and names a label once', () => {
    const { board, run } = setup();
    expect(() => run(board, [{ op: 'set_sources', sources: [{ kind: 'github-issues', label: 'oide', column: 'Approved' }] }])).toThrow(/never land in the queue/);
    expect(() => run(board, [{ op: 'set_sources', sources: [{ kind: 'github-issues', label: 'oide' }, { kind: 'github-issues', label: 'OIDE' }] }])).toThrow(/already a source/);
    const parse = (label: string) => BoardOps.safeParse([{ op: 'set_sources', sources: [{ kind: 'github-issues', label }] }]).success;
    expect(parse('')).toBe(false);
    expect(parse('  ')).toBe(false);
    expect(parse('a,b')).toBe(false);
    expect(parse('needs"triage')).toBe(false);
    expect(parse('bad\nlabel')).toBe(false);
    expect(parse('x'.repeat(51))).toBe(false);
    expect(parse('good first issue')).toBe(true);
    // At most five.
    expect(BoardOps.safeParse([{ op: 'set_sources', sources: Array.from({ length: 6 }, (_, i) => ({ kind: 'github-issues', label: `l${i}` })) }]).success).toBe(false);
  });

  it('deleting the column of a source falls back to the default; a file naming an unknown column is mended', () => {
    const { board, run } = setup();
    let b = run(board, [{ op: 'set_sources', sources: [{ kind: 'github-issues', label: 'oide', column: 'Proposed' }] }]).board;
    b = run(b, [{ op: 'delete_column', column: 'Proposed' }]).board;
    expect(b.sources).toEqual([{ kind: 'github-issues', label: 'oide' }]);
    const raw = { ...defaultBoard(ids()), sources: [{ kind: 'github-issues', label: 'oide', column: 'col_gone' }] };
    expect(parseBoard(JSON.stringify(raw)).sources).toEqual([{ kind: 'github-issues', label: 'oide' }]);
    expect(() => checkBoard(raw as KanbanBoard)).toThrow(/unknown column col_gone/);
  });

  it('a board file with sources that do not fit still opens: bad entries dropped, at most five kept', () => {
    const b = defaultBoard(ids());
    const ok = (label: string) => ({ kind: 'github-issues', label });
    const raw = { ...b, sources: [ok('a'), { kind: 'linear', team: 'x' }, ok('bad,label'), ok('b'), ok('c'), ok('d'), ok('e'), ok('f')] };
    expect(parseBoard(JSON.stringify(raw)).sources?.map((s) => s.label)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(parseBoard(JSON.stringify({ ...b, sources: 'nope' })).sources).toEqual([]);
    expect(parseBoard(JSON.stringify(b)).sources).toBeUndefined();
  });

  it('a column that becomes the queue is no longer a source column', () => {
    const { board, run } = setup();
    let b = run(board, [{ op: 'set_sources', sources: [{ kind: 'github-issues', label: 'oide', column: 'Proposed' }, { kind: 'github-issues', label: 'bug', column: 'In review' }] }]).board;
    b = run(b, [{ op: 'set_roles', queue: 'Proposed' }]).board;
    expect(b.sources).toEqual([{ kind: 'github-issues', label: 'oide' }, { kind: 'github-issues', label: 'bug', column: col(b, 'In review').id }]);
    // The list can still be edited as a whole.
    expect(run(b, [{ op: 'set_sources', sources: b.sources!.slice(1) }]).board.sources).toHaveLength(1);
  });

  it('set_sources is its own telemetry area and says so in the history', () => {
    const { board, run } = setup();
    const ops: BoardOp[] = [{ op: 'set_sources', sources: [{ kind: 'github-issues', label: 'oide' }] }];
    const r = run(board, ops);
    expect(boardOpsArea(ops)).toBe('sources');
    expect(describeBoardOps(board, r.board, ops, r.results)).toBe('Changed the sources');
  });
});

describe('kanban boards: designs linked to cards (kanban-boards.md › Designs)', () => {
  const add = (b: KanbanBoard, run: ReturnType<typeof setup>['run']) => {
    const r = run(b, [{ op: 'add_card', title: 'Build login', body: 'Make the login screen.' }]);
    return { board: r.board, cardId: r.results[0]!.cardId! };
  };

  it('link_artifact and unlink_artifact keep a list without repeats, in link order', () => {
    const { board, run } = setup();
    const { board: b, cardId } = add(board, run);
    const linked = run(b, [{ op: 'link_artifact', cardId, artifactId: 'design-1' }, { op: 'link_artifact', cardId, artifactId: 'design-2' }, { op: 'link_artifact', cardId, artifactId: 'design-1' }]).board;
    expect(linked.cards[0]!.designs).toEqual(['design-1', 'design-2']);
    const unlinked = run(linked, [{ op: 'unlink_artifact', cardId, artifactId: 'design-1' }, { op: 'unlink_artifact', cardId, artifactId: 'not-linked' }]).board;
    expect(unlinked.cards[0]!.designs).toEqual(['design-2']);
    expect(run(unlinked, [{ op: 'unlink_artifact', cardId, artifactId: 'design-2' }]).board.cards[0]!.designs).toBeUndefined();
    expect(parseBoard(serializeBoard(linked))).toEqual(linked);
  });

  it('refuses an 11th design, and an id that is not one', () => {
    const { board, run } = setup();
    const { board: b, cardId } = add(board, run);
    const ten = Array.from({ length: 10 }, (_, i) => `design-${i}`);
    const full = run(b, [{ op: 'update_card', cardId, designs: ten }]).board;
    expect(() => run(full, [{ op: 'link_artifact', cardId, artifactId: 'design-10' }])).toThrow(/at most 10 designs/);
    expect(BoardOps.safeParse([{ op: 'update_card', cardId, designs: [...ten, 'design-10'] }]).success).toBe(false);
    expect(BoardOps.safeParse([{ op: 'link_artifact', cardId, artifactId: '../x y' }]).success).toBe(false);
  });

  it('add_card and update_card set the whole list; newDesignLinks names only what a batch added', () => {
    const { board, run } = setup();
    const r = run(board, [{ op: 'add_card', title: 'A', designs: ['d1', 'd1', 'd2'] }]);
    const cardId = r.results[0]!.cardId!;
    expect(r.board.cards[0]!.designs).toEqual(['d1', 'd2']);
    expect([...newDesignLinks(board, r.board)]).toEqual([[cardId, ['d1', 'd2']]]);
    const next = run(r.board, [{ op: 'update_card', cardId, designs: ['d2', 'd3'] }]).board;
    expect([...newDesignLinks(r.board, next)]).toEqual([[cardId, ['d3']]]);
    expect(newDesignLinks(next, run(next, [{ op: 'update_card', cardId, designs: [] }]).board).size).toBe(0);
  });

  it('a file with a design linked twice is mended when read', () => {
    const { board, run } = setup();
    const { board: b } = add(board, run);
    const raw = JSON.parse(serializeBoard(b)) as KanbanBoard;
    raw.cards[0]!.designs = ['d1', 'd1'];
    expect(parseBoard(JSON.stringify(raw)).cards[0]!.designs).toEqual(['d1']);
  });

  it('the linked designs are part of what a person approves; a card without any hashes as before', () => {
    const card = { title: 'A', body: 'b', blockedBy: [] as string[] };
    expect(cardApprovalContent(card)).toBe(JSON.stringify(['A', 'b', []]));
    expect(cardContentHash({ ...card, designs: [] })).toBe(cardContentHash(card));
    expect(cardContentHash({ ...card, designs: ['d1'] })).not.toBe(cardContentHash(card));
  });

  it('history, telemetry area, link actions and board_read', () => {
    const { board, run } = setup();
    const { board: b, cardId } = add(board, run);
    const ops: BoardOp[] = [{ op: 'link_artifact', cardId, artifactId: 'd1' }];
    const r = run(b, ops);
    expect(describeBoardOps(b, r.board, ops, r.results)).toBe('Linked a design to "Build login"');
    const back: BoardOp[] = [{ op: 'unlink_artifact', cardId, artifactId: 'd1' }];
    expect(describeBoardOps(r.board, run(r.board, back).board, back, run(r.board, back).results)).toBe('Unlinked a design from "Build login"');
    expect(boardOpsArea(ops)).toBe('design_link');
    expect(boardOpsArea([...ops, ...back])).toBe('design_link');
    expect(boardDesignLinkActions(ops)).toEqual(['link']);
    expect(boardDesignLinkActions([...back, { op: 'add_card', title: 'B', designs: ['d2'] }])).toEqual(['unlink', 'link']);
    expect(boardDesignLinkActions([{ op: 'update_card', cardId, title: 'x' }])).toEqual([]);
    expect(boardForAgent(r.board, { cardId })).toMatchObject({ designs: ['d1'] });
    expect((boardForAgent(r.board) as { cards: unknown[] }).cards[0]).toMatchObject({ designs: 1 });
  });

  it("the card's brief tells the builder to read each linked design and build to match it", () => {
    const { board, run } = setup();
    const { board: b, cardId } = add(board, run);
    const card = run(b, [{ op: 'link_artifact', cardId, artifactId: 'design-1' }]).board.cards[0]!;
    const ids = { boardId: 'art-b', boardTitle: 'Backlog' };
    const goal = goalForCard(b, card, ids, { designs: [{ id: 'design-1', title: 'Login  screen' }] });
    expect(goal).toContain('This card links the design "Login screen" (artifact design-1): read it with artifacts_read and build to match it.');
    // Autopilot (approved content only): the design by id; its title is not part of the approval.
    const auto = goalForCard(b, card, ids, { approvedOnly: true, designs: [{ id: 'design-1', title: 'Login screen' }] });
    expect(auto).toContain('This card links the design artifact design-1: read it with artifacts_read and build to match it.');
    expect(auto).not.toContain('Login screen');
    expect(goalForCard(b, card, ids)).not.toContain('This card links');
  });

  it('asks for the code index only when told to, and still does when the card is long enough to be cut off', () => {
    const { board, run } = setup();
    const ids = { boardId: 'art-b', boardTitle: 'Backlog' };
    const { board: b, cardId } = add(board, run);
    const goal = (body: string, codeIndex?: boolean) => {
      const next = run(b, [{ op: 'update_card', cardId, body }]).board;
      return goalForCard(next, next.cards[0]!, ids, { approvedOnly: true, ...(codeIndex === undefined ? {} : { codeIndex }) });
    };
    expect(CODE_INDEX_LINE).toBe('Before you search or read code for this card, call `spannercg_explore` with the names and files the card mentions.');
    expect(goal('Short')).not.toContain('spannercg');
    expect(goal('Short', false)).not.toContain('spannercg');
    for (const body of ['Short', 'x'.repeat(61_000)]) {
      const text = goal(body, true);
      expect(text.includes('[…the card is longer: read it with board_read]')).toBe(body.length > 60_000);
      expect(text.slice(text.lastIndexOf('\n---\n'))).toContain(`\n${CODE_INDEX_LINE}\n`);
    }
  });
});
