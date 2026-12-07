import { oide } from '../../lib/bridge';
import { navigate } from '../../stores/router';
import { useArtifactFeedback } from './feedbackStore';

/**
 * Where an artifact agent is shown: its artifact's open view with the Agent panel showing (ADR 0017,
 * amendment 2026-12-07; it is never on the Wall). The Command bar, a desktop notification, a toast's
 * Open and the Artifacts rail item's needs-you mark all go here, never to Focus.
 */
export function openArtifactAgent(artifactId: string): void {
  useArtifactFeedback.getState().setPanelOpen(true);
  navigate('artifacts', { artifactId, open: true });
}

/** Main's `artifacts.openRequested` (a desktop notification about an artifact agent was clicked). */
export function connectArtifactOpenRequests(): () => void {
  return oide.on('artifacts.openRequested', ({ id }) => openArtifactAgent(id));
}
