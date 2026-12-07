// @vitest-environment jsdom
/**
 * Plan with an agent (PlanDialog.tsx): the Goal hint's platform keys, and what the dialog says before
 * Start about the board's current conversation (none, idle, working) and after a `busy` answer.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentSummary, ArtifactMeta, defaultBoard, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { useAgents } from '../../../stores/agents';
import { PlanDialog } from './PlanDialog';

const now = Date.UTC(2026, 11, 7);
const meta = ArtifactMeta.parse({ id: 'art-b', slug: 'backlog', title: 'Backlog', kind: 'board', projectId: 'p1', location: 'repo', version: 1, entry: 'board.json', createdAt: now, updatedAt: now });

const agent = (extra: Partial<AgentSummary> = {}) =>
  AgentSummary.parse({
    id: 'ag-chat',
    projectId: 'p1',
    title: 'Sort the backlog',
    status: 'done',
    mode: 'acceptEdits',
    model: 'opus',
    effort: 'high',
    workIn: 'artifact-folder',
    artifactId: meta.id,
    createdAt: now,
    updatedAt: now,
    ...extra,
  });
const planner = agent({ id: 'ag-plan', title: 'Plan: Add SSO', status: 'running', createdAt: now + 1 });

function renderOn(platform: string, invoke: (command: string, input: unknown) => Promise<unknown> = async () => []) {
  installFallbackBridge({ invoke, on: () => () => {}, platform } as unknown as OideBridge);
  const onStarted = vi.fn();
  render(<PlanDialog meta={meta} board={defaultBoard()} onClose={() => {}} onStarted={onStarted} />);
  return onStarted;
}

function withLive(a: AgentSummary | null) {
  act(() => useAgents.setState({ byId: a ? { [a.id]: a } : {}, order: a ? [a.id] : [] }));
}

function typeGoal() {
  fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Add SSO' } });
}

const IDLE_NOTICE = " is this board's current conversation. Starting planning ends it and starts a new one. The earlier one stays in History.";
const WORKING_NOTICE = ' is working now. Stop and plan ends its turn and starts a new conversation. The earlier one stays in History.';

beforeEach(() => withLive(null));
afterEach(cleanup);

describe('PlanDialog Goal hint', () => {
  it('names ⌘ Enter on macOS', () => {
    renderOn('darwin');
    expect(screen.getByText('What you want, in a few sentences. Paste a screenshot to show it. ⌘ Enter starts.')).toBeTruthy();
  });

  it.each(['win32', 'linux'])('names Ctrl+Enter on %s', (platform) => {
    renderOn(platform);
    expect(screen.getByText('What you want, in a few sentences. Paste a screenshot to show it. Ctrl+Enter starts.')).toBeTruthy();
  });
});

describe("PlanDialog and the board's current conversation", () => {
  it('without one: no notice, Start planning', () => {
    renderOn('win32');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: 'Start planning' })).toBeTruthy();
  });

  it('an archived conversation is not current', () => {
    withLive(agent({ archived: { at: now, reason: 'archived-by-user', worktreeRemoved: false } }));
    renderOn('win32');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('button', { name: 'Start planning' })).toBeTruthy();
  });

  it('idle: names it, says it ends and stays in History, and starts a new conversation without stop', async () => {
    const live = agent();
    withLive(live);
    const invoke = vi.fn(async () => planner);
    const onStarted = renderOn('win32', invoke);
    const note = screen.getByRole('status');
    expect(note.textContent).toBe(`Sort the backlog${IDLE_NOTICE}`);
    expect(note.querySelector('strong')?.textContent).toBe('Sort the backlog');
    expect(note.className).toContain('text-ink-2');
    expect(screen.queryByRole('alert')).toBeNull();
    typeGoal();
    fireEvent.click(screen.getByRole('button', { name: 'Start new conversation' }));
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(planner, live));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('artifacts.planBoard', expect.not.objectContaining({ stop: true }));
  });

  it.each(['running', 'needs-permission'] as const)('%s: says it is working and Stop and plan sends stop', async (status) => {
    const live = agent({ status });
    withLive(live);
    const invoke = vi.fn(async () => planner);
    const onStarted = renderOn('win32', invoke);
    expect(screen.getByRole('status').textContent).toBe(`Sort the backlog${WORKING_NOTICE}`);
    expect(screen.queryByRole('button', { name: 'Start new conversation' })).toBeNull();
    typeGoal();
    fireEvent.click(screen.getByRole('button', { name: 'Stop and plan' }));
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(planner, live));
    expect(invoke).toHaveBeenCalledWith('artifacts.planBoard', expect.objectContaining({ id: meta.id, goal: 'Add SSO', stop: true }));
  });

  it('a busy answer (it started a turn after the dialog opened) shows the working notice, not the raw error', async () => {
    withLive(agent());
    const raw = '[busy] Sort the backlog is still working on this artifact. Stop it first.';
    const invoke = vi.fn(async (_c: string, input: unknown) => {
      if ((input as { stop?: boolean }).stop) return planner;
      throw new Error(raw);
    });
    const onStarted = renderOn('win32', invoke);
    typeGoal();
    fireEvent.click(screen.getByRole('button', { name: 'Start new conversation' }));
    await screen.findByRole('button', { name: 'Stop and plan' });
    expect(screen.getByRole('status').textContent).toBe(`Sort the backlog${WORKING_NOTICE}`);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/Stop it first/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Stop and plan' }));
    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
    expect(invoke).toHaveBeenLastCalledWith('artifacts.planBoard', expect.objectContaining({ stop: true }));
  });
});
