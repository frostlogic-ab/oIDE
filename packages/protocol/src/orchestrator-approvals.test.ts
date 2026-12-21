import { describe, expect, it } from 'vitest';
import { Commands } from './ipc.js';
import {
  CONFIRM_COMMANDS,
  confirmationFor,
  isProtectedPath,
  hasCancelWord,
  isOrchestratorCancelOnly,
  OrchestratorConfirmAnswerInput,
  PromptAnswerInput,
  promptConfirmLabel,
  PROMPT_OUTCOME_LINES,
  PromptAnswerOutcome,
} from './orchestrator-approvals.js';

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
    expect(confirmationFor('settings.saveProjectDesignRules', { projectId: 'p', rules: null })).toBeTruthy();
    expect(confirmationFor('settings.saveTechnique', { technique: {}, projectId: 'p' })).toBe("Change a project's technique");
    expect(confirmationFor('settings.saveTechnique', { technique: {} })).toBeUndefined();
  });

  it('running code waits: scripts, checks, a language server installer, extension commands; a pull that pushes', () => {
    for (const c of ['terminal.runScript', 'terminal.write', 'checks.run', 'lsp.install', 'extensions.runCommand', 'extensions.runDeployTarget', 'custom.probeCommand']) {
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
