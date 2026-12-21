import { describe, expect, it } from 'vitest';
import { Commands } from './ipc.js';
import {
  CONFIRM_COMMANDS,
  confirmationFor,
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

  it('leaves reads and unknown names alone', () => {
    for (const name of ['agents.list', 'artifacts.get', 'settings.get', 'toString', 'constructor', 'nope.nothing']) expect(confirmationFor(name, {}), name).toBeUndefined();
  });

  it('the pill answers cancel or now for one countdown id', () => {
    expect(OrchestratorConfirmAnswerInput.safeParse({ id: 'confirm-1', action: 'now' }).success).toBe(true);
    expect(OrchestratorConfirmAnswerInput.safeParse({ id: 'confirm-1', action: 'allow' }).success).toBe(false);
    expect(Object.keys(Commands)).toContain('orchestrator.confirmAnswer');
  });
});
