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
  PromptAnswerOutcome, cardsConfirmLabel, cardsConfirmSpoken, CONFIRM_LABEL_MAX } from './orchestrator-approvals.js';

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

describe('the countdown says what it changes', () => {
  const names: Record<string, string> = { 'agent:a1': 'Fix login', 'artifact:d1': 'Landing page', 'artifact:b1': 'Backlog', 'project:p1': 'oide' };
  const nameOf = (target: string, id: string) => names[`${target}:${id}`];
  const change = (patch: unknown) => confirmationFor('settings.update', { patch }, nameOf);

  it('names the agent, artifact or project, and keeps the general line for an unknown id', () => {
    const lines: Array<[string, Record<string, unknown>, string, string]> = [
      ['git.mergeLocal', { agentId: 'a1' }, 'Merge Fix login into main', 'Merge work'],
      ['agents.remove', { agentId: 'a1', deleteWorktree: true }, 'Remove Fix login and its worktree', 'Remove an agent and its worktree'],
      ['agents.remove', { agentId: 'a1', deleteWorktree: false }, 'Remove Fix login', 'Remove an agent and its worktree'],
      ['artifacts.delete', { id: 'd1' }, 'Delete Landing page', 'Delete an artifact'],
      ['artifacts.boardApply', { id: 'b1', ops: [{ op: 'delete_card', cardId: 'c' }] }, 'Delete from the board Backlog', 'Delete from a board'],
      ['autopilot.setEnabled', { boardId: 'b1', enabled: true }, 'Switch Autopilot on for Backlog', 'Switch Autopilot on for a board'],
      ['projects.delete', { projectId: 'p1' }, 'Delete the project oide', 'Delete a project'],
      ['settings.saveProjectSetup', { projectId: 'p1', setup: 'npm ci' }, 'Change the worktree setup command of oide', "Change a project's worktree setup command"],
      ['settings.saveProjectSetup', { projectId: 'p1', setup: null }, 'Remove the worktree setup command of oide', "Change a project's worktree setup command"],
      ['projects.remove', { projectId: 'p1' }, 'Remove oide from oIDE', 'Remove a project from oIDE'],
    ];
    for (const [command, input, named, general] of lines) {
      expect(confirmationFor(command, input, nameOf), command).toBe(named);
      expect(confirmationFor(command, input, () => undefined), command).toBe(general);
      expect(confirmationFor(command, input), command).toBe(general);
    }
  });

  it('every target is looked up by a key its command takes', () => {
    for (const [name, rule] of Object.entries(CONFIRM_COMMANDS)) {
      if (!rule.about) continue;
      const input = Commands[name as keyof typeof Commands].input as unknown as { shape: Record<string, unknown> };
      expect(Object.keys(input.shape), name).toContain(rule.about.key);
      expect(rule.about.line('X1', {}), name).toContain('X1');
    }
  });

  it('a title is made one safe, short line; one with nothing left counts as unknown', () => {
    const merge = (title: string) => confirmationFor('git.mergeLocal', { agentId: 'a' }, () => title);
    expect(merge('Fix\n\u202elogin\u200b\t page')).toBe('Merge Fix login page into main');
    expect(merge('x'.repeat(200))).toBe(`Merge ${'x'.repeat(79)}… into main`);
    expect(merge(' \u200b\n')).toBe('Merge work');
  });

  it('names one setting and its new value', () => {
    expect(change({ agents: { maxRunning: 5 } })).toBe('Change Max running to 5');
    expect(change({ agents: { autopilot: { usageCeiling: 0.7 } } })).toBe('Change Usage ceiling to 70%');
    expect(change({ orchestrator: { confirmSeconds: 9 } })).toBe('Change Countdown to 9 seconds');
    expect(change({ orchestrator: { speakReplies: false } })).toBe('Turn off Speak replies');
    expect(change({ agents: { verification: { reviewer: true } } })).toBe('Turn on Reviewer');
    expect(change({ claude: { defaultMode: 'bypassPermissions' } })).toBe('Change Claude Code default mode to Bypass');
    expect(change({ keybindings: { 'wall.open': ['Ctrl+K'] } })).toBe('Change Shortcut for wall.open to Ctrl+K');
    expect(change({ agents: { maxRunning: null } })).toBe('Reset Max running to default');
    expect(change({ agents: null })).toBe('Reset Agents settings to default');
    expect(change({ agents: { notifications: { snoozedUntil: 0 } } })).toBe('Change Do not disturb to off');
  });

  it("names the project of a project's own setting", () => {
    expect(change({ agents: { landing: { mode: { p1: 'merge_main' } } } })).toBe('Change How work lands in oide to merge into main');
    expect(change({ agents: { landing: { localMerge: { p1: { push: true } } } } })).toBe('Turn on Push main after each merge in oide');
    expect(change({ agents: { landing: { mode: { gone: 'manual' } } } })).toBe('Change How work lands for a project to manual');
  });

  it('lists several settings, and says how many more when they do not fit', () => {
    expect(change({ agents: { maxRunning: 5, verification: { reviewer: true } }, claude: { extraFlags: '--x' } })).toBe('Change 3 settings: Max running: 5, Reviewer: on, Claude Code extra CLI flags');
    const many = change({ permissions: { humanPaths: [], defaults: { shell: 'allow' } }, orchestrator: Object.fromEntries(['enabled', 'wakeWord', 'speakReplies', 'announceEvents', 'startOnPartial', 'confirmSeconds', 'tapPauseMs', 'effort', 'model', 'voiceMode', 'sttLanguage', 'driveSpeed'].map((k) => [k, null])) })!;
    expect(many).toMatch(/^Change 14 settings: .* and \d+ more$/);
    expect(many.length).toBeLessThanOrEqual(CONFIRM_LABEL_MAX);
  });

  it('never shows a text that may hold a secret: the name only', () => {
    const secret = 'sk-live-123';
    expect(change({ claude: { extraFlags: `--api-key ${secret}` } })).toBe('Change Claude Code extra CLI flags');
    expect(change({ orchestrator: { apiKey: secret } })).toBe('Change Orchestrator api key');
    for (const patch of [
      { models: { custom: [{ id: 'm', name: 'Mine', extraEnv: { API_KEY: secret } }] } },
      { permissions: { alwaysAllowed: [`Bash(curl -H "Authorization: ${secret}")`] } },
      { agents: { maxRunning: { token: secret } } },
      { apiKey: secret, agents: { maxRunning: 5 } },
      { somethingNew: [secret] },
    ])
      expect(change(patch), JSON.stringify(patch)).not.toContain(secret);
  });

  it('a patch that names no setting keeps the general line', () => {
    for (const patch of [{}, undefined, 'x']) expect(change(patch)).toBe('Change settings');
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

describe('cardsConfirmSpoken (cards_approve)', () => {
  it('says one card by its whole title, however long', () => {
    const title = `Encrypt ${'the vault '.repeat(19)}`.trim();
    expect(cardsConfirmSpoken(['Fix  login\n'])).toBe('Approve "Fix login" for work');
    expect(cardsConfirmSpoken([title])).toBe(`Approve "${title}" for work`);
  });

  it('says several cards by their count, with no title or piece of one', () => {
    for (const n of [2, 20]) expect(cardsConfirmSpoken(Array.from({ length: n }, (_, i) => `Encrypt the vault ${i} ${'x'.repeat(180)}`))).toBe(`Approve ${n} cards for work`);
  });

  it('still says when triage sent cards back', () => {
    expect(cardsConfirmSpoken(['A'], 1)).toBe('Approve "A" for work as it is, triage sent it back');
    expect(cardsConfirmSpoken(['A', 'B', 'C'], 2)).toBe('Approve 3 cards for work, 2 sent back by triage');
  });
});
