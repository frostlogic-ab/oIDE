import { openArtifactAgent } from '../screens/Artifacts/openArtifactAgent';
import { conversationArtifact, useAgents } from '../stores/agents';
import { navigate } from '../stores/router';

/** Shows the agent where it can be read and answered: in Focus, or in the Agent panel of the artifact it belongs to. */
export function openAgent(agentId: string): void {
  const artifactId = conversationArtifact(useAgents.getState().byId[agentId]);
  if (artifactId) openArtifactAgent(artifactId, agentId);
  else navigate('focus', { agentId });
}
