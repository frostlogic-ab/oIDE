import type { UiOpenRequest } from '@oide/protocol';
import { openArtifactAgent } from '../screens/Artifacts/openArtifactAgent';
import { navigate, type ScreenId } from '../stores/router';
import { oide } from './bridge';

/**
 * Open what the orchestrator's `ui_open` names (ADR 0059, wiki orchestrator.md › Showing the person something).
 * Main has checked every id; this only routes, as a click would: a screen, an artifact's view, a card on its board,
 * an agent in Focus (an artifact agent in its artifact's Agent panel), Review on an agent's branch (drive mode), or a
 * Settings section and block.
 */
export function openUiRequest(r: UiOpenRequest): void {
  switch (r.to) {
    case 'screen':
      // Every `UiScreen` takes no params, or only optional ones.
      (navigate as (screen: ScreenId, params: Record<string, never>) => void)(r.screen, {});
      return;
    case 'artifact':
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
  }
}

/** Main's `ui.open` (sent to the window the user used last). */
export function connectUiOpenRequests(): () => void {
  return oide.on('ui.open', openUiRequest);
}
