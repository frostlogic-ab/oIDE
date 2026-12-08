import { describe, expect, it } from 'vitest';
import { applyBoardOps, defaultBoard, type KanbanBoard } from './board.js';
import { BoardPlanError, boardPlanBrief, boardPlanColumn, checkPlanningOps } from './board-plan.js';
import { Commands } from './ipc.js';

let n = 0;
const ids = (prefix: string) => `${prefix}_${String(++n).padStart(10, '0')}`;
const named = (b: KanbanBoard, name: string) => b.columns.find((c) => c.name === name)!.id;

/** A board from before roles: To do, Doing, Done. */
function plainBoard(): KanbanBoard {
  return { type: 'oide-board', version: 1, columns: ['To do', 'Doing', 'Done'].map((name, i) => ({ id: `col${i}`, name, color: 'gray' as const })), properties: [], cards: [] };
}

describe('boardPlanColumn', () => {
  it('is the first column without a role: Proposed on a new board, To do on a board without roles', () => {
    expect(boardPlanColumn(defaultBoard(ids))?.name).toBe('Proposed');
    expect(boardPlanColumn(plainBoard())?.name).toBe('To do');
  });

  it('falls back to the first column that is neither the queue nor done, and is undefined when there is none', () => {
    const b = plainBoard();
    b.roles = { queue: 'col0', inProgress: 'col1', done: ['col2'] };
    expect(boardPlanColumn(b)?.name).toBe('Doing');
    b.columns = b.columns.filter((c) => c.id !== 'col1');
    expect(boardPlanColumn(b)).toBeUndefined();
  });
});

describe('checkPlanningOps', () => {
  it('pins every add_card to the plan column, whether the column is left out or named', () => {
    const b = defaultBoard(ids);
    const ops = checkPlanningOps(b, [{ op: 'add_card', title: 'A' }, { op: 'add_card', title: 'B', column: 'proposed' }], { author: 'agent:p' });
    const after = applyBoardOps(b, ops, { author: 'agent:p' }).board;
    expect(after.cards.map((c) => c.column)).toEqual([named(b, 'Proposed'), named(b, 'Proposed')]);
  });

  it('refuses with the rule it broke', () => {
    const b = defaultBoard(ids);
    const reason = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return e instanceof BoardPlanError ? e.reason : 'other';
      }
      return 'none';
    };
    expect(reason(() => checkPlanningOps(b, [{ op: 'add_card', title: 'A', column: 'Approved' }], { author: 'agent:p' }))).toBe('column');
    expect(reason(() => checkPlanningOps(b, [{ op: 'delete_column', column: 'Approved' }], { author: 'agent:p' }))).toBe('op');
    expect(reason(() => checkPlanningOps(b, [{ op: 'add_card', title: 'A', props: { Effort: 'XL' } }], { author: 'agent:p' }))).toBe('board');
  });
});

describe('checkPlanningOps: designs (kanban-boards.md › Designs)', () => {
  it("accepts add_card with designs, and links on the planner's own cards only", () => {
    const b = defaultBoard(ids);
    const ops = checkPlanningOps(b, [{ op: 'add_card', title: 'Build login', designs: ['design-1'] }], { author: 'agent:p' });
    const after = applyBoardOps(b, ops, { author: 'agent:p' }).board;
    const own = after.cards[0]!;
    expect(own.designs).toEqual(['design-1']);
    const more = checkPlanningOps(after, [{ op: 'link_artifact', cardId: own.id, artifactId: 'design-2' }, { op: 'update_card', cardId: own.id, designs: ['design-2'] }], { author: 'agent:p' });
    expect(applyBoardOps(after, more, { author: 'agent:p' }).board.cards[0]!.designs).toEqual(['design-2']);
    // Someone else's card: refused.
    const theirs = applyBoardOps(after, [{ op: 'add_card', title: 'User card' }], { author: 'user' });
    const userCard = theirs.results[0]!.cardId!;
    expect(() => checkPlanningOps(theirs.board, [{ op: 'link_artifact', cardId: userCard, artifactId: 'design-1' }], { author: 'agent:p' })).toThrow(BoardPlanError);
    expect(() => checkPlanningOps(theirs.board, [{ op: 'unlink_artifact', cardId: userCard, artifactId: 'design-1' }], { author: 'agent:p' })).toThrow(/only the cards you added/);
  });
});

describe('boardPlanBrief', () => {
  it("names the board, the goal, the plan column, the queue and the board's options", () => {
    const text = boardPlanBrief({ board: defaultBoard(ids), boardId: 'b1', boardTitle: 'Backlog', goal: '  Add SSO  ', projectPath: '/repos/web' });
    expect(text).toMatch(/^Plan this goal into cards on the oIDE kanban board "Backlog" \(board id b1\)\./);
    expect(text).toContain('## The goal\n\nAdd SSO\n');
    expect(text).toContain('board_read tool {"id":"b1"}');
    expect(text).toContain('Read, Grep and Glob in /repos/web');
    expect(text).toContain('into "Proposed"');
    expect(text).toContain('`## Why`');
    expect(text).toContain('`## What to build`');
    expect(text).toContain('`## Acceptance criteria`');
    expect(text).toContain('Priority (P0, P1, P2, P3) and Effort (S, M, L)');
    expect(text).toContain('never into "Approved"');
    expect(text).toMatch(/blockedBy/);
  });

  it('tells the planner about screenshots attached to the goal, only when there are some', () => {
    const input = { board: plainBoard(), boardId: 'b1', boardTitle: 'Todo', goal: 'Fix it', projectPath: '/p' };
    expect(boardPlanBrief(input)).not.toMatch(/screenshot/);
    expect(boardPlanBrief({ ...input, images: 0 })).not.toMatch(/screenshot/);
    expect(boardPlanBrief({ ...input, images: 1 })).toContain('## The goal\n\nFix it\n\nThe person attached a screenshot with the goal');
    expect(boardPlanBrief({ ...input, images: 3 })).toContain('The person attached 3 screenshots with the goal');
  });

  it('asks to link the design on every card that builds it only when a design is in the context', () => {
    const input = { board: defaultBoard(ids), boardId: 'b1', boardTitle: 'Backlog', goal: 'Build the design Checkout', projectPath: '/p' };
    expect(boardPlanBrief(input)).not.toMatch(/designs/);
    expect(boardPlanBrief({ ...input, designs: [] })).not.toMatch(/designs/);
    const one = boardPlanBrief({ ...input, designs: [{ id: 'd1', title: 'Checkout' }] });
    expect(one).toContain(`The goal's context has a design: "Checkout" (artifact id d1). Set designs on every card that builds part of it (add_card with designs: [the artifact id], or update_card)`);
    expect(one.indexOf('artifact id d1')).toBeLessThan(one.indexOf('## How to plan'));
    expect(boardPlanBrief({ ...input, designs: [{ id: 'd1', title: 'Checkout' }, { id: 'd2', title: 'Cart' }] })).toContain(`has designs: "Checkout" (artifact id d1), "Cart" (artifact id d2). Set designs on every card that builds part of one`);
  });

  it('leaves properties out on a board without Priority or Effort', () => {
    expect(boardPlanBrief({ board: plainBoard(), boardId: 'b1', boardTitle: 'Todo', goal: 'x', projectPath: '/p' })).toContain('props: leave them out');
  });
});

describe('artifacts.planBoard input', () => {
  const input = Commands['artifacts.planBoard'].input;

  it('takes where the dialog was opened, the board header when not given', () => {
    expect(input.parse({ id: 'board-1', goal: 'Add SSO' })).toMatchObject({ source: 'header', context: [] });
    expect(input.parse({ id: 'board-1', goal: 'Add SSO', source: 'agent_panel' })).toMatchObject({ source: 'agent_panel' });
  });

  it('refuses any other source', () => {
    expect(input.safeParse({ id: 'board-1', goal: 'Add SSO', source: 'chat' }).success).toBe(false);
  });
});
