// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, OrchestratorStatus } from '@oide/protocol';

const invoke = vi.fn(async (command: string, _input?: unknown): Promise<unknown> => (command === 'agents.events' ? [] : null));
vi.mock('../../lib/bridge', () => ({
  oide: { invoke: (command: string, input?: unknown) => invoke(command, input), on: () => () => {} },
  invokeOr: async (command: string, input: unknown, fallback: unknown) => (await invoke(command, input)) ?? fallback,
  ipcErrorMessage: (e: unknown) => String(e),
}));

const { OrchestratorPanel, WAITING_MARK } = await import('./OrchestratorPanel');
const { useOrchestrator } = await import('../../stores/orchestrator');
const { useAgents } = await import('../../stores/agents');

const status = (patch: Partial<OrchestratorStatus> = {}): OrchestratorStatus => ({
  state: 'working',
  agentId: 'o1',
  voiceMode: 'local',
  presentation: 'drive',
  realtimeKeys: { 'openai-realtime': false, 'gemini-live': false },
  ...patch,
});

const said = (seq: number, text: string): AgentEvent => ({ type: 'user-text', text, agentId: 'o1', seq, ts: seq }) as AgentEvent;

beforeEach(() => {
  invoke.mockClear();
  useAgents.setState({ events: { o1: [said(1, 'Write a feature card for offline sync.')] } });
  useOrchestrator.setState({ status: status(), plans: null });
});
afterEach(() => cleanup());

const transcript = () => within(screen.getByRole('list', { name: 'Orchestrator transcript' }));

describe('OrchestratorPanel: words that wait for the running turn', () => {
  it('shows a held message as the person’s line marked waiting, and drops the mark once it was sent', () => {
    render(<OrchestratorPanel variant="sidebar" />);
    // Main holds the second request while the first turn runs.
    act(() => useOrchestrator.getState().setStatus(status({ waiting: ['Also research how other editors sync.'] })));
    const held = transcript().getByText('Also research how other editors sync.').closest('li')!;
    expect(held).toHaveProperty('dataset.waiting', '');
    expect(within(held).getByText(WAITING_MARK)).toBeTruthy();
    expect(WAITING_MARK).toBe('waiting: read when the current step ends');
    // The sent line itself carries no mark.
    const first = transcript().getByText('Write a feature card for offline sync.').closest('li')!;
    expect(within(first).queryByText(WAITING_MARK)).toBeNull();

    // The turn ended: main sent the words (they are in its transcript now) and holds nothing.
    act(() => {
      useAgents.setState({ events: { o1: [said(1, 'Write a feature card for offline sync.'), said(2, 'Also research how other editors sync.')] } });
      useOrchestrator.getState().setStatus(status({ state: 'working' }));
    });
    expect(transcript().queryByText(WAITING_MARK)).toBeNull();
    expect(transcript().getAllByText('Also research how other editors sync.')).toHaveLength(1);
  });
});
