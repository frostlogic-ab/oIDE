// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AgentSummary,
  ArtifactMeta,
  defaultBoard,
  MAX_LIVE_ARTIFACT_CONVERSATIONS,
  type OideBridge,
} from '@oide/protocol';
import { installFallbackBridge } from '../../../lib/bridge';
import { useAgents } from '../../../stores/agents';
import { PlanDialog } from './PlanDialog';

const now = Date.UTC(2026, 11, 7);
const meta = ArtifactMeta.parse({ id: 'art-b', slug: 'backlog', title: 'Backlog', kind: 'board', projectId: 'p1', location: 'repo', version: 1, entry: 'board.json', createdAt: now, updatedAt: now });

function renderOn(platform: string) {
  installFallbackBridge({ invoke: async () => [], on: () => () => {}, platform } as unknown as OideBridge);
  render(<PlanDialog meta={meta} board={defaultBoard()} onClose={() => {}} onStarted={() => {}} />);
}

beforeEach(() => useAgents.setState({ byId: {}, order: [] }));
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

describe('PlanDialog next to live conversations', () => {
  const conversation = (id: string, title: string, status: AgentSummary['status'], createdAt: number) =>
    AgentSummary.parse({
      id,
      projectId: 'p1',
      title,
      status,
      mode: 'default',
      model: 'sonnet',
      workIn: 'artifact-folder',
      artifactId: 'art-b',
      createdAt,
      updatedAt: now,
    });
  const live = (...list: AgentSummary[]) =>
    useAgents.setState({
      byId: Object.fromEntries(list.map((a) => [a.id, a])),
      order: list.map((a) => a.id),
    });
  const planned = AgentSummary.parse({
    id: 'plan',
    projectId: 'p1',
    title: 'Plan: Add SSO',
    status: 'running',
    mode: 'auto',
    model: 'opus',
    workIn: 'artifact-folder',
    artifactId: 'art-b',
    boardPlan: true,
    createdAt: now,
    updatedAt: now,
  });

  function open() {
    const invoke = vi.fn(async () => planned);
    const onStarted = vi.fn();
    installFallbackBridge({ invoke, on: () => () => {}, platform: 'win32' } as unknown as OideBridge);
    render(<PlanDialog meta={meta} board={defaultBoard()} onClose={() => {}} onStarted={onStarted} />);
    const dialog = screen.getByRole('dialog', { name: 'Plan with an agent' });
    fireEvent.change(within(dialog).getByLabelText('Goal'), { target: { value: 'Add SSO' } });
    return { dialog, invoke, onStarted };
  }

  it('says nothing about other conversations when there are none, and an ended one does not count', () => {
    live(
      AgentSummary.parse({
        ...conversation('old', 'Ended chat', 'done', 1),
        archived: { at: now, reason: 'archived-by-user', worktreeRemoved: false },
      }),
    );
    const { dialog } = open();
    expect(dialog.textContent).not.toMatch(/keeps? going|live conversations/);
    expect(within(dialog).queryByRole('status')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Start planning' })).toBeTruthy();
  });

  it('says a working conversation keeps going (no Stop and plan) and starts alongside it', async () => {
    const chat = conversation('chat', 'Add a Shipped column', 'running', now - 1000);
    live(chat);
    const { dialog, invoke, onStarted } = open();
    const note = within(dialog).getByRole('status');
    expect(note.textContent).toBe(
      'Add a Shipped column keeps going. Switch between conversations at the top of the Agent panel.',
    );
    expect(note.querySelector('strong')?.textContent).toBe('Add a Shipped column');
    expect(note.className).toContain('text-ink-2');
    expect(within(dialog).queryByRole('button', { name: 'Stop and plan' })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start planning' }));
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(planned, [chat]));
    expect(invoke).toHaveBeenCalledWith('artifacts.planBoard', {
      id: 'art-b',
      goal: 'Add SSO',
      context: [],
      source: 'header',
    });
  });

  it('names two conversations that keep going, oldest first', () => {
    live(
      conversation('b', 'Sort the cards', 'ready-for-review', now - 500),
      conversation('a', 'Add a Shipped column', 'running', now - 1000),
    );
    const { dialog } = open();
    expect(dialog.textContent).toContain('Add a Shipped column and Sort the cards keep going.');
  });

  it(`at ${MAX_LIVE_ARTIFACT_CONVERSATIONS} live conversations says which one to end first, before Start (which is off)`, () => {
    live(
      conversation('a', 'Oldest, working', 'running', 1),
      conversation('b', 'Idle one', 'ready-for-review', 2),
      conversation('c', 'Newest', 'running', 3),
    );
    const { dialog, invoke } = open();
    expect(within(dialog).getByRole('alert').textContent).toMatch(
      /already has 3 live conversations, the most at once\. End one first \("Idle one", for example\): its tab's menu at the top of the Agent panel › End conversation/,
    );
    const start = within(dialog).getByRole('button', { name: 'Start planning' }) as HTMLButtonElement;
    expect(start.disabled).toBe(true);
    fireEvent.click(start);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("shows main's busy message when another conversation started in the meantime", async () => {
    live(conversation('a', 'Chat', 'running', 1));
    const { dialog, invoke, onStarted } = open();
    invoke.mockRejectedValueOnce(
      new Error('[busy] This artifact already has 3 live conversations, the most at once.'),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start planning' }));
    expect(await within(dialog).findByText(/already has 3 live conversations/)).toBeTruthy();
    expect(onStarted).not.toHaveBeenCalled();
  });
});
