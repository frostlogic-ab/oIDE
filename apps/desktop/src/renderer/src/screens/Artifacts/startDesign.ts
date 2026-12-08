/**
 * A new design whose agent starts at once (screen-artifacts.md › Start from, Turn into a design…):
 * `artifacts.create`, then `artifacts.startAgent` with the brief and the images. The design is made
 * even when its agent cannot start; the caller opens it on the Agent panel either way, and `error`
 * says why the agent did not start.
 */
import type { AgentSummary, ArtifactCreatedFrom, ArtifactMeta, MessageAttachment } from '@oide/protocol';
import { ipcErrorMessage, oide } from '../../lib/bridge';
import { useAgents } from '../../stores/agents';

export interface StartDesignInput {
  title: string;
  projectId: string;
  location: 'repo' | 'app-data';
  from: Exclude<ArtifactCreatedFrom, 'blank'>;
  /** The agent's first message. */
  text: string;
  attachments: readonly MessageAttachment[];
}

export interface StartedDesign {
  meta: ArtifactMeta;
  /** The design's agent, or `null` when it could not start (`error` says why). */
  agent: AgentSummary | null;
  error?: string;
}

/** Throws only when the design itself could not be created. */
export async function startDesign(input: StartDesignInput): Promise<StartedDesign> {
  const meta = await oide.invoke('artifacts.create', { title: input.title, kind: 'design', projectId: input.projectId, location: input.location, from: input.from });
  try {
    const agent = await oide.invoke('artifacts.startAgent', {
      id: meta.id,
      projectId: input.projectId,
      text: input.text,
      ...(input.attachments.length ? { attachments: [...input.attachments] } : {}),
    });
    // Show it at once (the Agent panel selects it); the agents.summary event brings the same summary.
    useAgents.getState().applySummary(agent);
    return { meta, agent };
  } catch (err) {
    return { meta, agent: null, error: ipcErrorMessage(err) };
  }
}
