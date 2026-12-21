// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentSummary, type OideBridge } from '@oide/protocol';
import { installFallbackBridge } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';
import { useRouter } from '../../stores/router';
import { useArtifactFeedback } from '../../screens/Artifacts/feedbackStore';
import { Rail } from './Rail';

const now = Date.now();
const agent = (id: string, status: AgentSummary['status'], extra: Partial<AgentSummary> = {}) =>
  AgentSummary.parse({ id, projectId: 'oide', title: `Agent ${id}`, status, mode: 'default', model: 'sonnet', createdAt: now, updatedAt: now, ...extra });
const set = (list: AgentSummary[]) => useAgents.setState({ byId: Object.fromEntries(list.map((a) => [a.id, a])), order: list.map((a) => a.id), loaded: true });

beforeEach(() => {
  installFallbackBridge({ invoke: (async () => ({})) as unknown as OideBridge['invoke'], on: () => () => {}, platform: 'win32' });
  useRouter.setState({ route: { screen: 'wall', params: {} }, back: [], forward: [] });
  useArtifactFeedback.getState().setPanelOpen(true);
});
afterEach(() => {
  cleanup();
  delete (window as { oide?: unknown }).oide;
});

const nav = () => screen.getByRole('navigation', { name: 'Primary' });

describe('Rail: the Artifacts item while an artifact agent needs you (ADR 0017, amendment 2026-12-07)', () => {
  it('no mark when none waits: a click goes to the Artifacts grid', () => {
    set([agent('a-run', 'running', { artifactId: 'art-site', workIn: 'artifact-folder' }), agent('a-work', 'needs-permission')]);
    render(<Rail active="agents" />);
    const item = within(nav()).getByRole('button', { name: 'Artifacts' });
    expect(within(item).queryByTestId('rail-artifacts-needs')).toBeNull();
    fireEvent.click(item);
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: {} });
  });

  it('counts artifact agents that wait for a permission or an answer; a click opens the artifact with the prompt in its panel', () => {
    useArtifactFeedback.getState().setPanelOpen(false);
    set([
      agent('a-perm', 'needs-permission', { artifactId: 'art-site', workIn: 'artifact-folder' }),
      agent('a-ask', 'has-question', { artifactId: 'art-docs', workIn: 'artifact-folder' }),
      // A worktree agent (also one an artifact agent started) is the Wall's, not counted here.
      agent('a-started', 'needs-permission', { startedBy: 'a-perm' }),
    ]);
    render(<Rail active="agents" />);
    const item = within(nav()).getByRole('button', { name: 'Artifacts: 2 artifact agents need you' });
    expect(within(item).getByTestId('rail-artifacts-needs').textContent).toBe('2');
    fireEvent.click(item);
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-site', open: true } });
    expect(useArtifactFeedback.getState().panelOpen).toBe(true);

    // Answered: the mark goes.
    act(() => set([agent('a-perm', 'running', { artifactId: 'art-site', workIn: 'artifact-folder' })]));
    expect(within(nav()).getByRole('button', { name: 'Artifacts' })).toBeTruthy();
    expect(screen.queryByTestId('rail-artifacts-needs')).toBeNull();
  });
});

describe('Rail: Autopilot', () => {
  it('sits right after Source control; a click opens it and Back returns to the screen before', () => {
    const { rerender } = render(<Rail active="agents" />);
    const names = within(nav())
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label') ?? b.textContent);
    expect(names.indexOf('Autopilot')).toBe(names.indexOf('Source control') + 1);
    fireEvent.click(within(nav()).getByRole('button', { name: 'Autopilot' }));
    expect(useRouter.getState().route).toEqual({ screen: 'autopilot', params: {} });
    rerender(<Rail active="autopilot" />);
    expect(within(nav()).getByRole('button', { name: 'Autopilot' }).getAttribute('aria-current')).toBe('page');
    act(() => useRouter.getState().goBack());
    expect(useRouter.getState().route.screen).toBe('wall');
  });
});
