import { describe, expect, it } from 'vitest';
import { applyBoardOps, cardContentHash, defaultBoard, type KanbanBoard } from './board.js';
import { Commands } from './ipc.js';
import {
  BOARD_APPLY_APPROVES,
  BOARD_APPLY_CHANGES_APPROVED,
  boardApplyApproval,
  CONFIRM_COMMANDS,
  confirmationFor,
  isProtectedPath,
  hasCancelWord,
  isOrchestratorCancelOnly,
  OrchestratorConfirmAnswerInput,
  PromptAnswerInput,
  promptConfirmLabel,
  PROMPT_OUTCOME_LINES,
  PromptAnswerOutcome, cardsConfirmLabel, CONFIRM_LABEL_MAX } from './orchestrator-approvals.js';

describe('cancel words', () => {
  it('match "cancel", "stop", "wait" and "no" as words of their own, in any case and punctuation', () => {
    for (const t of ['No!', 'stop', 'Wait a second', 'cancel that', 'no, no, no', 'STOP.', 'okay wait']) expect(hasCancelWord(t), t).toBe(true);
    for (const t of ['I know', 'nobody', 'cancellation', 'stopwatch', 'yes go ahead', 'now', '']) expect(hasCancelWord(t), t).toBe(false);
  });

  it('use up a transcript that says nothing else', () => {
    for (const t of ['No.', 'stop, stop', 'wait!', 'Cancel']) expect(isOrchestratorCancelOnly(t), t).toBe(true);
    for (const t of ['no, allow only the tests', 'wait, what is it doing?', '', '...']) expect(isOrchestratorCancelOnly(t), t).toBe(false);
  });
});

describe('prompt_answer input', () => {
  it('takes an exact request id, allow, deny or always, and answers for a question', () => {
    expect(PromptAnswerInput.safeParse({ requestId: 'perm-1', decision: 'allow' }).success).toBe(true);
    expect(PromptAnswerInput.safeParse({ requestId: 'perm-1', decision: 'always' }).success).toBe(true);
    expect(PromptAnswerInput.safeParse({ requestId: 'perm-1', decision: 'deny', answers: { 'Which?': 'A' } }).success).toBe(true);
    expect(PromptAnswerInput.safeParse({ requestId: 'perm-1', decision: 'yes' }).success).toBe(false);
    expect(PromptAnswerInput.safeParse({ requestId: '', decision: 'allow' }).success).toBe(false);
    expect(PromptAnswerInput.safeParse({ requestId: 'perm-1', decision: 'allow', always: true }).success).toBe(false);
  });

  it('has a line to say for every outcome', () => {
    for (const o of PromptAnswerOutcome.options) expect(PROMPT_OUTCOME_LINES[o], o).toBeTruthy();
  });

  it('labels the pill with the step and the agent', () => {
    expect(promptConfirmLabel('allow', 'Run npm test', 'Fix the login')).toBe('Allow Run npm test for Fix the login');
    expect(promptConfirmLabel('always', '  Run   npm test ', 'Fix the login')).toBe('Always allow Run npm test for Fix the login');
    expect(promptConfirmLabel('allow', 'x'.repeat(400), 'A').length).toBe(300);
  });
});

describe('CONFIRM_COMMANDS', () => {
  it('names registered commands only', () => {
    for (const name of Object.keys(CONFIRM_COMMANDS)) expect(Object.keys(Commands), name).toContain(name);
  });

  it('covers deletes, archives, worktree removal, approvals, merges, landing and Bypass', () => {
    for (const name of ['artifacts.delete', 'artifacts.folderDelete', 'agents.archive', 'agents.remove', 'artifacts.boardApprove', 'git.mergeLocal', 'landing.revert']) {
      expect(confirmationFor(name, {}), name).toBeTruthy();
    }
    expect(confirmationFor('artifacts.boardApply', { id: 'b', ops: [{ op: 'delete_card', cardId: 'c_1' }] })).toBe('Delete from a board');
    expect(confirmationFor('artifacts.boardApply', { id: 'b', ops: [{ op: 'move_card', cardId: 'c_1', column: 'Done' }] })).toBeUndefined();
    expect(confirmationFor('agents.spawn', { mode: 'bypassPermissions' })).toBe('Start an agent in Bypass mode');
    expect(confirmationFor('agents.spawn', { mode: 'default' })).toBeUndefined();
    // Answering a prompt through the command registry is the same Allow as prompt_answer.
    expect(confirmationFor('agents.answerPermission', { agentId: 'a', answer: { requestId: 'r', behavior: 'allow' } })).toBeTruthy();
    expect(confirmationFor('agents.answerPermission', { agentId: 'a', answer: { requestId: 'r', behavior: 'deny' } })).toBeUndefined();
  });

  it('every write to a project file waits, and a protected path (ADR 0035) says so on the pill', () => {
    expect(confirmationFor('files.write', { root: '/r', path: '.oide/permissions.json', content: '{}' })).toBe('Change a protected file: .oide/permissions.json');
    expect(confirmationFor('files.write', { root: '/r', path: 'package.json', content: '{}' })).toBe('Change a protected file: package.json');
    expect(confirmationFor('files.write', { root: '/r', path: '.github/workflows/ci.yml', content: '' })).toBe('Change a protected file: .github/workflows/ci.yml');
    expect(confirmationFor('files.write', { root: '/r', path: 'src/app.ts', content: '' })).toBe('Write src/app.ts');
    expect(confirmationFor('files.create', { root: '/r', path: '.claude/settings.json', kind: 'file' })).toBe('Change a protected file: .claude/settings.json');
    expect(confirmationFor('files.rename', { root: '/r', from: 'notes.json', to: '.mcp.json' })).toBe('Change a protected file: notes.json → .mcp.json');
    expect(confirmationFor('files.copy', { fromRoot: '/a', from: 'x.json', toRoot: '/r', toDir: '.oide' })).toBe('Copy x.json into a protected folder');
    expect(confirmationFor('files.writeImage', { root: '/r', path: 'a.png', base64: 'x' })).toBe('Write a.png');
    expect(confirmationFor('files.writeImage', { root: '/r', path: 'a.png', base64: 'x', overwrite: true })).toBe('Replace the image a.png');
    expect(isProtectedPath('src/app.ts')).toBe(false);
    expect(isProtectedPath('.OIDE/Permissions.json')).toBe(true);
  });

  it("trusting a project and every write to its .oide files wait; untrusting and the person's own techniques do not", () => {
    expect(confirmationFor('projects.trust', { projectId: 'p', trusted: true })).toBe('Trust a project: its setup, allow rules and MCP servers will run');
    expect(confirmationFor('projects.trust', { projectId: 'p', trusted: false })).toBeUndefined();
    expect(confirmationFor('settings.saveProjectConfig', { projectId: 'p', humanPaths: [] })).toBe("Change a project's paths that always need a person");
    expect(confirmationFor('settings.saveProjectPermissions', { projectId: 'p', allow: [], ask: [], deny: [] })).toBeTruthy();
    for (const setup of ['npm ci', null]) expect(confirmationFor('settings.saveProjectSetup', { projectId: 'p', setup })).toBe("Change a project's worktree setup command");
    expect(confirmationFor('settings.saveProjectDesignRules', { projectId: 'p', rules: null })).toBeTruthy();
    expect(confirmationFor('settings.saveTechnique', { technique: {}, projectId: 'p' })).toBe("Change a project's technique");
    expect(confirmationFor('settings.saveTechnique', { technique: {} })).toBeUndefined();
  });

  it('running code waits: scripts, checks, a language server installer, extension commands; a pull that pushes', () => {
    for (const c of ['terminal.runScript', 'terminal.write', 'checks.run', 'verification.rerunLine', 'lsp.install', 'extensions.runCommand', 'extensions.runDeployTarget', 'extensions.runProjectCommand', 'extensions.runStatusAction', 'custom.probeCommand']) {
      expect(confirmationFor(c, {}), c).toBeTruthy();
    }
    expect(confirmationFor('git.pullDiverged', { projectId: 'p', strategy: 'rebase', push: true })).toBe('Pull and push main');
    expect(confirmationFor('git.pullDiverged', { projectId: 'p', strategy: 'rebase', push: false })).toBeUndefined();
  });

  it('leaves reads and unknown names alone', () => {
    for (const name of ['agents.list', 'artifacts.get', 'settings.get', 'toString', 'constructor', 'nope.nothing']) expect(confirmationFor(name, {}), name).toBeUndefined();
  });

  it('the pill answers cancel or now for one countdown id', () => {
    expect(OrchestratorConfirmAnswerInput.safeParse({ id: 'confirm-1', action: 'now' }).success).toBe(true);
    expect(OrchestratorConfirmAnswerInput.safeParse({ id: 'confirm-1', action: 'allow' }).success).toBe(false);
    expect(Object.keys(Commands)).toContain('orchestrator.confirmAnswer');
  });
});

describe('boardApplyApproval: an orchestrator batch that approves work (ADR 0037)', () => {
  /** The default board (queue: Approved) with one card in Proposed and one in Approved. */
  const board = (): KanbanBoard => {
    const b = defaultBoard();
    return applyBoardOps(
      b,
      [
        { op: 'add_card', title: 'Fix header', column: 'Proposed' },
        { op: 'add_card', title: 'Ship it', column: 'Approved' },
      ],
      { author: 'user' },
    ).board;
  };
  const none = new Set<string>();

  it('adding a card into the queue column approves it', () => {
    expect(boardApplyApproval(board(), { ops: [{ op: 'add_card', title: 'Delete prod', column: 'Approved' }] }, none)).toBe(BOARD_APPLY_APPROVES);
    // By the column's id too, and when set_roles in the same batch makes its column the queue.
    const b = board();
    const proposed = b.columns[0]!.id;
    expect(boardApplyApproval(b, { ops: [{ op: 'add_card', title: 'x', column: b.roles!.queue! }] }, none)).toBe(BOARD_APPLY_APPROVES);
    expect(boardApplyApproval(b, { ops: [{ op: 'set_roles', queue: proposed }, { op: 'add_card', title: 'x', column: 'Proposed' }] }, none)).toBe(BOARD_APPLY_APPROVES);
    // Anywhere else (the first column by default): nothing to approve.
    expect(boardApplyApproval(b, { ops: [{ op: 'add_card', title: 'x' }] }, none)).toBeUndefined();
    expect(boardApplyApproval(b, { ops: [{ op: 'add_card', title: 'x', column: 'In progress' }] }, none)).toBeUndefined();
  });

  it('moving a card into the queue approves it only with the seen hash the store checks', () => {
    const b = board();
    const card = b.cards[0]!;
    expect(boardApplyApproval(b, { ops: [{ op: 'move_card', cardId: card.id, column: 'Approved' }], seen: { [card.id]: cardContentHash(card) } }, none)).toBe(BOARD_APPLY_APPROVES);
    expect(boardApplyApproval(b, { ops: [{ op: 'delete_column', column: 'Proposed', moveCardsTo: 'Approved' }], seen: { [card.id]: cardContentHash(card) } }, none)).toBe(BOARD_APPLY_APPROVES);
    // No seen hash (or a stale one): the store approves nothing, so no countdown.
    expect(boardApplyApproval(b, { ops: [{ op: 'move_card', cardId: card.id, column: 'Approved' }] }, none)).toBeUndefined();
    expect(boardApplyApproval(b, { ops: [{ op: 'move_card', cardId: card.id, column: 'Approved' }], seen: { [card.id]: 'stale' } }, none)).toBeUndefined();
    expect(boardApplyApproval(b, { ops: [{ op: 'move_card', cardId: card.id, column: 'In progress' }], seen: { [card.id]: cardContentHash(card) } }, none)).toBeUndefined();
  });

  it('editing an approved card that stays in the queue changes what is approved', () => {
    const b = board();
    const queued = b.cards[1]!;
    const approved = new Set([queued.id]);
    expect(boardApplyApproval(b, { ops: [{ op: 'update_card', cardId: queued.id, body: 'Also drop the database' }] }, approved)).toBe(BOARD_APPLY_CHANGES_APPROVED);
    // Not approved, a comment, or a move out of the queue: no countdown.
    expect(boardApplyApproval(b, { ops: [{ op: 'update_card', cardId: queued.id, body: 'More detail' }] }, none)).toBeUndefined();
    expect(boardApplyApproval(b, { ops: [{ op: 'add_comment', cardId: queued.id, text: 'Looks good' }] }, approved)).toBeUndefined();
    expect(boardApplyApproval(b, { ops: [{ op: 'move_card', cardId: queued.id, column: 'Proposed' }, { op: 'update_card', cardId: queued.id, title: 'Later' }] }, approved)).toBeUndefined();
  });

  it('a batch that cannot apply, or a board without a queue, needs no countdown', () => {
    expect(boardApplyApproval(board(), { ops: [{ op: 'move_card', cardId: 'c_missing', column: 'Approved' }] }, none)).toBeUndefined();
    const b = board();
    delete b.roles!.queue;
    expect(boardApplyApproval(b, { ops: [{ op: 'add_card', title: 'x', column: 'Approved' }] }, none)).toBeUndefined();
  });
});

describe('cardsConfirmLabel (cards_approve)', () => {
  it('names one card, or all of them, and says when triage sent one back', () => {
    expect(cardsConfirmLabel(['Fix  login\n'])).toBe('Approve "Fix login" for work');
    expect(cardsConfirmLabel(['A', 'B', 'C'])).toBe('Approve 3 cards for work: "A", "B", "C"');
    expect(cardsConfirmLabel(['A'], 1)).toBe('Approve "A" for work as it is (triage sent it back)');
    expect(cardsConfirmLabel(['A', 'B'], 1)).toMatch(/^Approve 2 cards for work \(1 sent back by triage\): "A", "B"$/);
  });

  it('cuts long titles, never the list: 20 long titles all still show', () => {
    const titles = Array.from({ length: 20 }, (_, i) => `${String.fromCharCode(97 + i)}${'-'.repeat(199)}`);
    const label = cardsConfirmLabel(titles, 20);
    expect(label.length).toBeLessThanOrEqual(CONFIRM_LABEL_MAX);
    for (const t of titles) expect(label).toContain(`"${t[0]}-`);
  });
});
