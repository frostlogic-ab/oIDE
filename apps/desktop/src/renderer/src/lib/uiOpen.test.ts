import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SetupState, UI_SCREENS, type UiOpenRequest, type UiSettingsAnchor, type UiSettingsSection } from '@oide/protocol';
import type { SectionId } from '../screens/Settings';
import { useWall } from '../screens/Wall/wallState';
import type { SettingsAnchor } from '../stores/router';

const listeners = new Map<string, (payload: unknown) => void>();
vi.mock('./bridge', () => ({
  oide: {
    invoke: async () => ({}),
    on: (event: string, fn: (payload: unknown) => void) => {
      listeners.set(event, fn);
      return () => listeners.delete(event);
    },
  },
}));

const { connectUiOpenRequests, openUiRequest } = await import('./uiOpen');
const { useRouter } = await import('../stores/router');
const { useArtifactFeedback } = await import('../screens/Artifacts/feedbackStore');
const { useReadinessPanel } = await import('../screens/Artifacts/Board/openReadiness');
const { useScope } = await import('../stores/scope');
const { useOrchestrator } = await import('../stores/orchestrator');
const { useSetup } = await import('../stores/setup');
const { driveSelector } = await import('./drive');

/** The protocol's lists of Settings sections and blocks are the Settings screen's own (a compile-time check). */
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const sectionsMatch: Equal<SectionId, UiSettingsSection> = true;
const anchorsMatch: Equal<SettingsAnchor, UiSettingsAnchor> = true;

describe("the orchestrator's ui_open in the window (ADR 0059)", () => {
  beforeEach(() => {
    useRouter.setState({ route: { screen: 'usage', params: {} }, back: [], forward: [] });
    useArtifactFeedback.setState({ panelOpen: false });
  });

  it('keeps its Settings sections and blocks in step with the Settings screen', () => {
    expect(sectionsMatch && anchorsMatch).toBe(true);
  });

  it('opens every screen it may name, with a history step', () => {
    for (const screen of UI_SCREENS) {
      openUiRequest({ to: 'screen', screen });
      expect(useRouter.getState().route).toEqual({ screen, params: screen === 'setup' ? { step: 'how' } : {} });
    }
    expect(useRouter.getState().back.length).toBeGreaterThan(0);
  });

  it('opens setup on the first step that is not done, and leaves someone who is in it on their step', () => {
    useSetup.setState({ state: SetupState.parse({ origin: 'existing', tabShown: false, answers: { work: 'many', subs: ['claude'] } }) });
    openUiRequest({ to: 'screen', screen: 'setup' });
    expect(useRouter.getState().route).toEqual({ screen: 'setup', params: { step: 'agents' } });
    useRouter.getState().navigate('setup', { step: 'vault' });
    openUiRequest({ to: 'screen', screen: 'setup' });
    expect(useRouter.getState().route).toEqual({ screen: 'setup', params: { step: 'vault' } });
    useSetup.setState({ state: null });
  });

  it('opens Settings › Setup', () => {
    openUiRequest({ to: 'settings', section: 'first-run' });
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'first-run' } });
  });

  it("opens an artifact's view", () => {
    openUiRequest({ to: 'artifact', artifactId: 'art-1' });
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-1', open: true } });
  });

  it('opens a card on its board', () => {
    openUiRequest({ to: 'artifact', artifactId: 'board-1', cardId: 'c_1' });
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'board-1', open: true, cardId: 'c_1' } });
  });

  it('opens a board with its Autopilot readiness panel', () => {
    useReadinessPanel.getState().close();
    openUiRequest({ to: 'artifact', artifactId: 'board-1' });
    expect(useReadinessPanel.getState().boardId).toBeNull();
    openUiRequest({ to: 'artifact', artifactId: 'board-1', readiness: true });
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'board-1', open: true } });
    expect(useReadinessPanel.getState()).toMatchObject({ boardId: 'board-1', from: 'orchestrator' });
    useReadinessPanel.getState().close();
  });

  it("opens Review on an agent's branch (drive mode, before a review or merge command)", () => {
    openUiRequest({ to: 'review', agentId: 'agt-1' });
    expect(useRouter.getState().route).toEqual({ screen: 'review', params: { agentId: 'agt-1' } });
  });

  it('opens an agent in Focus, and an artifact agent in its artifact with the Agent panel showing', () => {
    openUiRequest({ to: 'agent', agentId: 'agt-1' });
    expect(useRouter.getState().route).toEqual({ screen: 'focus', params: { agentId: 'agt-1' } });
    openUiRequest({ to: 'agent', agentId: 'agt-2', artifactId: 'art-2' });
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-2', open: true } });
    expect(useArtifactFeedback.getState().panelOpen).toBe(true);
  });

  it('opens a Settings section on a block, for a project', () => {
    openUiRequest({ to: 'settings', section: 'projects', anchor: 'checks', projectId: 'p1' });
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: { section: 'projects', anchor: 'checks', projectId: 'p1' } });
    openUiRequest({ to: 'settings' });
    expect(useRouter.getState().route).toEqual({ screen: 'settings', params: {} });
  });

  it('opens the Autopilot screen with its own route params; a projectId switches the scope first', () => {
    useScope.setState({ scope: 'all' });
    openUiRequest({ to: 'autopilot', node: 'review', range: '30d' });
    expect(useRouter.getState().route).toEqual({ screen: 'autopilot', params: { node: 'review', range: '30d' } });
    expect(useScope.getState().scope).toBe('all');
    openUiRequest({ to: 'autopilot', projectId: 'p1', runId: 'agt-run', tab: 'runs', by: 'any' });
    expect(useScope.getState().scope).toBe('p1');
    expect(useRouter.getState().route).toEqual({ screen: 'autopilot', params: { runId: 'agt-run', tab: 'runs', by: 'any' } });
    // Back returns to the stage before: each ui_open is a history step.
    useRouter.getState().goBack();
    expect(useRouter.getState().route.params).toEqual({ node: 'review', range: '30d' });
  });

  it("drive mode pulses an Autopilot inspector row by its data-setting", () => {
    expect(driveSelector({ kind: 'setting', setting: 'agents.verification.maxRounds' })).toBe('[data-setting="agents.verification.maxRounds"]');
  });

  it("routes main's ui.open events until disconnected", () => {
    const off = connectUiOpenRequests();
    const request: UiOpenRequest = { to: 'screen', screen: 'wall' };
    useWall.setState({ view: 'archived', lastLive: 'line' });
    listeners.get('ui.open')!(request);
    expect(useRouter.getState().route.screen).toBe('wall');
    expect(useWall.getState().view).toBe('line');
    // One on its way when the person took the window from a drive stays unopened.
    useOrchestrator.setState({ drive: 'paused' });
    listeners.get('ui.open')!({ to: 'screen', screen: 'usage' });
    expect(useRouter.getState().route.screen).toBe('wall');
    useOrchestrator.setState({ drive: 'off' });
    off();
    expect(listeners.has('ui.open')).toBe(false);
  });
});
