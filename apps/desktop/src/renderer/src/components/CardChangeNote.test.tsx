// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../lib/bridge';
import { useUi } from '../stores/ui';
import { CardChangeNote, StoppedForNote, cardChangeParts } from './CardChangeNote';

const invoke = vi.fn(async (_command: string, _input?: unknown): Promise<unknown> => ({ ok: true }));
const agent = (over: Record<string, unknown>) => AgentSummary.parse({ id: 'a-1', projectId: 'oide', title: 'Fix it', status: 'running', mode: 'auto', model: 'opus', createdAt: 1, updatedAt: 2, ...over });
const change = (over: Record<string, unknown> = {}) => ({ boardId: 'b-1', cardId: 'c-1', cardTitle: 'Fix login', parts: ['title', 'body', 'criteria'], canSend: true, ...over });

beforeEach(() => {
  invoke.mockClear();
  invoke.mockImplementation(async () => ({ ok: true }));
  installFallbackBridge({ invoke: invoke as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
});
afterEach(cleanup);

describe('CardChangeNote', () => {
  it('names what changed and Send the changes sends them, once at a time', async () => {
    render(<CardChangeNote agent={agent({ cardChange: change() })} />);
    expect(screen.getByRole('note', { name: 'Card changed' }).textContent).toContain('The card changed since this agent started · title, description and criteria');
    const send = screen.getByRole('button', { name: 'Send the changes' }) as HTMLButtonElement;
    fireEvent.click(send);
    expect(screen.getByRole('button', { name: 'Sending…' }).hasAttribute('disabled')).toBe(true);
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('agents.sendCardChanges', { agentId: 'a-1' }));
    await waitFor(() => expect(useUi.getState().toasts.some((t) => t.message === "Sent the card's changes to the agent.")).toBe(true));
  });

  it('toasts the reason when main refuses', async () => {
    invoke.mockImplementation(async () => {
      throw new Error('[conflict] Nothing to send.');
    });
    render(<CardChangeNote agent={agent({ cardChange: change() })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send the changes' }));
    await waitFor(() => expect(useUi.getState().toasts.some((t) => t.level === 'error' && t.message.includes('Nothing to send.'))).toBe(true));
  });

  it('shows only a note, no button, when an agent or a pull made the change', () => {
    render(<CardChangeNote agent={agent({ cardChange: change({ canSend: false, parts: ['criteria'] }) })} />);
    expect(screen.queryByRole('button')).toBeNull();
    const note = screen.getByRole('note', { name: 'Card changed' });
    expect(note.textContent).toContain('· criteria');
    expect(note.textContent).toContain("An agent or a pull changed it, so oIDE won't send it. Edit the card yourself to send it.");
  });

  it('shows nothing when the card has not changed', () => {
    const { container } = render(<CardChangeNote agent={agent({})} />);
    expect(container.textContent).toBe('');
  });

  it('lists the parts in plain words', () => {
    expect(cardChangeParts(['title'])).toBe('title');
    expect(cardChangeParts(['title', 'criteria'])).toBe('title and criteria');
  });
});

describe('StoppedForNote', () => {
  it('says the card was moved, and where', () => {
    render(<StoppedForNote agent={agent({ status: 'stopped', stoppedFor: { reason: 'card-closed', cardTitle: 'Fix login', column: "Won't do", at: 1 } })} />);
    const note = screen.getByRole('note', { name: 'Stopped for its card' });
    expect(note.textContent).toContain("Stopped because you moved its card to Won't do");
    expect(note.textContent).toContain('Fix login');
    expect(note.textContent).toContain('Its worktree is kept');
  });

  it('says the card was deleted', () => {
    render(<StoppedForNote agent={agent({ status: 'stopped', stoppedFor: { reason: 'card-deleted', cardTitle: 'Fix login', at: 1 } })} />);
    expect(screen.getByRole('note').textContent).toContain('Stopped because you deleted its card');
  });

  it('shows only while the agent is stopped', () => {
    render(<StoppedForNote agent={agent({ status: 'running', stoppedFor: { reason: 'card-deleted', cardTitle: 'Fix login', at: 1 } })} />);
    expect(screen.queryByRole('note')).toBeNull();
  });
});
