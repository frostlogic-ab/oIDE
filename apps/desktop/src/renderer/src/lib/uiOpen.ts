import type { UiOpenRequest } from '@oide/protocol';
import { openArtifactAgent } from '../screens/Artifacts/openArtifactAgent';
import { openBoardReadiness } from '../screens/Artifacts/Board/openReadiness';
import { useWall } from '../screens/Wall/wallState';
import { useOrchestrator } from '../stores/orchestrator';
import { navigate, type ScreenId } from '../stores/router';
import { useScope } from '../stores/scope';
import { oide } from './bridge';
import { openSetup } from './setup/open';

/**
 * Open what the orchestrator's `ui_open` names (ADR 0059, wiki orchestrator.md › Showing the person something).
 * Main has checked every id; this only routes, as a click would: a screen, an artifact's view, a card on its board, a
 * board with its readiness panel, an agent in Focus (an artifact agent in its artifact's Agent panel), Review on an
 * agent's branch (drive mode), a Settings section and block, or the Autopilot screen on a stage, an edge or a run (its
 * `projectId` switches the window's scope first, as the header's scope switcher does).
 */
export function openUiRequest(r: UiOpenRequest): void {
  switch (r.to) {
    case 'screen':
      // "Show me the agents" never means the archived ones, like the "Go to Agents" command.
      if (r.screen === 'wall') useWall.getState().showLive();
      // On the step the person would go on at; one already in setup stays where they are.
      if (r.screen === 'setup') return openSetup('orchestrator');
      // Every other `UiScreen` takes no params, or only optional ones.
      (navigate as (screen: ScreenId, params: Record<string, never>) => void)(r.screen, {});
      return;
    case 'artifact':
      if (r.readiness) return openBoardReadiness(r.artifactId, 'orchestrator');
      navigate('artifacts', { artifactId: r.artifactId, open: true, ...(r.cardId ? { cardId: r.cardId } : {}) });
      return;
    case 'agent':
      if (r.artifactId) openArtifactAgent(r.artifactId, r.agentId);
      else navigate('focus', { agentId: r.agentId });
      return;
    case 'review':
      navigate('review', { agentId: r.agentId });
      return;
    case 'settings':
      navigate('settings', { ...(r.section ? { section: r.section } : {}), ...(r.anchor ? { anchor: r.anchor } : {}), ...(r.projectId ? { projectId: r.projectId } : {}) });
      return;
    case 'autopilot': {
      const { to: _to, projectId, ...params } = r;
      if (projectId && useScope.getState().scope !== projectId) void useScope.getState().setScope(projectId).catch(() => undefined);
      navigate('autopilot', params);
      return;
    }
  }
}

/**
 * Main's `ui.open` (sent to the window the user used last). One that was on its way when the person took the window from
 * a drive does not move it any more.
 */
export function connectUiOpenRequests(): () => void {
  return oide.on('ui.open', (r) => {
    if (useOrchestrator.getState().drive !== 'paused') openUiRequest(r);
  });
}
