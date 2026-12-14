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
    // A bare test name is a regex on the full path: in a worktree named after the card it matches every file.
    expect(text).toContain('names it by its path, e.g. `e2e/login.spec.ts`, never by a bare name');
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

  describe('what changed in the design since it was last planned', () => {
    const input = { board: defaultBoard(ids), boardId: 'b1', boardTitle: 'Backlog', goal: 'Build the design Checkout', projectPath: '/p', designs: [{ id: 'd1', title: 'Checkout' }] };
    const list = [
      '# What changed in "Checkout"',
      '',
      'v3 → v5: 2 versions, 1 file changed, +1 −1 lines',
      '',
      '## `index.html` (changed)',
      '',
      '```diff',
      '- <button>Pay</button>',
      '+ <button>Pay now</button>',
      '```',
    ].join('\n');

    it('has no section and the plain step 6 without design changes', () => {
      for (const text of [boardPlanBrief(input), boardPlanBrief({ ...input, designChanges: [] })]) {
        expect(text).not.toContain('What changed in the design');
        expect(text).not.toContain('Design changes');
        expect(text).toContain('6. End your turn with the cards you added, in the order they can be done, one line each.\n');
      }
    });

    it('lists the changes inline after the designs line, asks to cover every one and to map them in step 6', () => {
      const text = boardPlanBrief({ ...input, designChanges: [{ id: 'd1', title: 'Checkout', from: 3, to: 5, text: list }] });
      const section = text.indexOf('## What changed in the design');
      expect(section).toBeGreaterThan(text.indexOf('artifact id d1'));
      expect(section).toBeLessThan(text.indexOf('## How to plan'));
      expect(text).toContain(
        'The design "Checkout" changed from v3 to v5 since it was last planned. Every change below must end up in a card, or be named as already done in the code (check it). Small changes (a colour, a label, a spacing value) count as much as big ones.',
      );
      expect(text).toContain('+ <button>Pay now</button>');
      expect(text).not.toContain('working folder');
      expect(text).toMatch(/6\. End your turn with the cards you added.*Then a "Design changes" list: each change .* with the card that covers it, or "already in the code: <file>"/);
    });

    it('with a file, names it and gives only the outline inline', () => {
      const outline = ['# What changed in "Checkout"', '', 'v3 → v5: 2 versions, 40 files changed, +9000 −12 lines', '', '## Files', '', '- `index.html`: changed, +9000 −12 lines'].join('\n');
      const text = boardPlanBrief({ ...input, designChanges: [{ id: 'd1', title: 'Checkout', from: 3, to: 5, text: outline, file: 'design-changes-d1.md' }] });
      expect(text).toContain('oIDE wrote it to `design-changes-d1.md` in your working folder');
      expect(text).toContain('40 files changed');
      expect(text).not.toContain('```diff');
      expect(text).toContain('Every change below must end up in a card');
    });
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

  it('takes one version per design to list the changes since', () => {
    expect(input.parse({ id: 'board-1', goal: 'x', designSince: [{ id: 'd1', version: 3 }] })).toMatchObject({ designSince: [{ id: 'd1', version: 3 }] });
    expect(input.safeParse({ id: 'board-1', goal: 'x', designSince: [{ id: 'd1', version: 3 }, { id: 'd1', version: 4 }] }).success).toBe(false);
    expect(input.safeParse({ id: 'board-1', goal: 'x', designSince: [{ id: 'd1', version: 0 }] }).success).toBe(false);
  });
});
