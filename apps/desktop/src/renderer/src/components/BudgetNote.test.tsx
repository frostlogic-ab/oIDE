// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentBudget, OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../lib/bridge';
import { BudgetNote } from './BudgetNote';

const invoke = vi.fn(async (command: string): Promise<unknown> => {
  if (command === 'agents.resume') return { ok: true };
  throw new Error(`[not_implemented] ${command}`);
});
installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });

afterEach(() => {
  cleanup();
  invoke.mockClear();
});

const budget: AgentBudget = { tokens: 1_234_567, workingMs: 40 * 60_000, maxTokens: 2_000_000, maxMs: 3 * 3_600_000, budgets: 1 };
const over = (extra: Partial<AgentBudget> = {}): AgentBudget => ({ ...budget, tokens: 2_100_000, over: { kind: 'tokens', at: 1 }, ...extra });

describe('BudgetNote (budget per card, ADR 0039)', () => {
  it('under budget: Review shows the spend so far; Focus (compact) shows nothing; no budget, no note', () => {
    render(<BudgetNote agent={{ id: 'a1', status: 'running', budget }} />);
    expect(screen.getByRole('note', { name: 'Budget per card' }).textContent).toContain('Spent so far: 1.2M of 2M tokens · 40 min of 3 h.');
    cleanup();
    render(<BudgetNote agent={{ id: 'a1', status: 'running', budget }} compact />);
    expect(screen.queryByRole('note')).toBeNull();
    cleanup();
    render(<BudgetNote agent={{ id: 'a1', status: 'running' }} />);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('over and paused: the reason, what Continue does to the gate, and Continue resumes it', async () => {
    render(<BudgetNote agent={{ id: 'a1', status: 'paused', budget: over({ regate: true }) }} compact />);
    const note = screen.getByRole('note', { name: 'Over its budget' });
    expect(note.textContent).toContain('Over its budget: 2.1M tokens / 40 min');
    expect(note.textContent).toContain('oIDE paused it after its turn');
    expect(note.textContent).toContain('runs the verification gate again on the work it submitted');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('agents.resume', { agentId: 'a1' }));
  });

  it('held after a turn that ended in an error: still says so and offers Continue; no Continue when it cannot resume', () => {
    render(<BudgetNote agent={{ id: 'a1', status: 'error', budget: over() }} />);
    const note = screen.getByRole('note', { name: 'Over its budget' });
    expect(note.textContent).not.toContain('paused it');
    expect(note.textContent).toContain('the verification gate runs again when it next submits');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
    cleanup();
    render(<BudgetNote agent={{ id: 'a1', status: 'stopped', budget: over(), resumeBlocked: 'The worktree was deleted.' }} />);
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });
});
