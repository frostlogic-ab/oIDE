import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UI_SCREENS, type UiOpenRequest, type UiSettingsAnchor, type UiSettingsSection } from '@oide/protocol';
import type { SectionId } from '../screens/Settings';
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

/** The protocol's lists of Settings sections and blocks are the Settings screen's own (a compile-time check). */
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
const sectionsMatch: Equal<SectionId, UiSettingsSection> = true;
const anchorsMatch: Equal<SettingsAnchor, UiSettingsAnchor> = true;

describe("the orchestrator's ui_open in the window (ADR 0059)", () => {
  beforeEach(() => {
    useRouter.setState({ route: { screen: 'usage', params: {} }, back: [], forward: [] });
    useArtifactFeedback.getState().setPanelOpen(false);
  });

  it('keeps its Settings sections and blocks in step with the Settings screen', () => {
    expect(sectionsMatch && anchorsMatch).toBe(true);
  });

  it('opens every screen it may name, with a history step', () => {
    for (const screen of UI_SCREENS) {
      openUiRequest({ to: 'screen', screen });
      expect(useRouter.getState().route).toEqual({ screen, params: {} });
    }
    expect(useRouter.getState().back.length).toBeGreaterThan(0);
  });

  it("opens an artifact's view", () => {
    openUiRequest({ to: 'artifact', artifactId: 'art-1' });
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'art-1', open: true } });
  });

  it('opens a card on its board', () => {
    openUiRequest({ to: 'artifact', artifactId: 'board-1', cardId: 'c_1' });
    expect(useRouter.getState().route).toEqual({ screen: 'artifacts', params: { artifactId: 'board-1', open: true, cardId: 'c_1' } });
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

  it("routes main's ui.open events until disconnected", () => {
    const off = connectUiOpenRequests();
    const request: UiOpenRequest = { to: 'screen', screen: 'wall' };
    listeners.get('ui.open')!(request);
    expect(useRouter.getState().route.screen).toBe('wall');
    off();
    expect(listeners.has('ui.open')).toBe(false);
  });
});
