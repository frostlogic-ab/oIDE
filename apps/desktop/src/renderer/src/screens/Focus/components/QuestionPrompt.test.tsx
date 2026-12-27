// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { askedQuestions, type PermissionRequest } from '@oide/protocol';
import { SKIPPED_QUESTIONS } from '../model/questions';
import { PermissionPrompt } from './PermissionPrompt';

const invoke = vi.fn(async (..._a: unknown[]) => ({ ok: true }));
vi.mock('../../../lib/bridge', () => ({ oide: { invoke: (...a: unknown[]) => invoke(...a) }, ipcErrorMessage: (e: unknown) => String(e) }));

afterEach(() => {
  cleanup();
  invoke.mockClear();
});

const request: PermissionRequest = {
  requestId: 'perm-1',
  agentId: 'a-1',
  toolName: 'AskUserQuestion',
  input: {
    questions: [
      { question: 'Which database?', header: 'Storage', multiSelect: false, options: [{ label: 'SQLite', description: 'One local file' }, { label: 'Postgres' }] },
      { question: 'Which targets?', header: 'Targets', multiSelect: true, options: [{ label: 'macOS' }, { label: 'Windows' }] },
    ],
  },
  summary: 'Asks: Which database?',
  createdAt: 0,
};

describe('AskUserQuestion prompt', () => {
  it('shows the questions instead of Allow / Deny and sends the answers', () => {
    expect(askedQuestions(request)).toHaveLength(2);
    render(<PermissionPrompt agentId="a-1" request={request} projectName="oide" />);
    expect(screen.queryByRole('button', { name: /allow once/i })).toBeNull();
    const send = screen.getByRole('button', { name: 'Send answers' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);

    fireEvent.click(screen.getByRole('radio', { name: /SQLite/ }));
    expect(send.disabled).toBe(true); // the second question is still open
    fireEvent.click(screen.getByRole('checkbox', { name: 'macOS' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Windows' }));
    fireEvent.click(send);

    expect(invoke).toHaveBeenCalledWith('agents.answerPermission', {
      agentId: 'a-1',
      answer: { requestId: 'perm-1', behavior: 'allow', always: false, updatedInput: { answers: { 'Which database?': 'SQLite', 'Which targets?': 'macOS, Windows' } } },
    });
  });

  it('takes a typed Other answer', () => {
    render(<PermissionPrompt agentId="a-1" request={{ ...request, input: { questions: [(request.input as { questions: unknown[] }).questions[0]] } }} projectName="oide" />);
    fireEvent.change(screen.getAllByRole('textbox', { name: 'Other' })[0]!, { target: { value: 'DuckDB' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    expect(invoke).toHaveBeenCalledWith('agents.answerPermission', expect.objectContaining({ answer: expect.objectContaining({ updatedInput: { answers: { 'Which database?': 'DuckDB' } } }) }));
  });

  it('Skip denies with a note to carry on', () => {
    render(<PermissionPrompt agentId="a-1" request={request} projectName="oide" />);
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(invoke).toHaveBeenCalledWith('agents.answerPermission', { agentId: 'a-1', answer: { requestId: 'perm-1', behavior: 'deny', message: SKIPPED_QUESTIONS } });
  });

  it('four options and Other have a hit area for a finger; a tap on an option\'s text picks it', () => {
    const options = ['Green', 'Amber', 'Blue', 'Red'].map((label) => ({ label, description: `About ${label}` }));
    render(<PermissionPrompt agentId="a-1" request={{ ...request, input: { questions: [{ question: 'Which colour?', header: 'Colour', multiSelect: false, options }] } }} projectName="oide" />);
    const radios = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(radios).toHaveLength(4);
    for (const r of radios) expect(r.closest('label')!.className).toContain('touch:min-h-11');
    expect(screen.getByRole('textbox', { name: 'Other' }).className).toContain('touch:h-11');
    fireEvent.click(screen.getByText('About Blue'));
    expect(radios.map((r) => r.checked)).toEqual([false, false, true, false]);
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    expect(invoke).toHaveBeenCalledWith('agents.answerPermission', expect.objectContaining({ answer: expect.objectContaining({ updatedInput: { answers: { 'Which colour?': 'Blue' } } }) }));
  });
});
