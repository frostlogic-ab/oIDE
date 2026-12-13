import type { AgentSummary } from '@oide/protocol';
import { useArtifactRepoState } from '../../../components/ArtifactCommit';
import { isVideoExport, tileBodyKind } from '../../Wall/logic';
import { CommitArtifactAction, OpenArtifactLink, PrActions, ReviewDiffLink } from '../../Wall/components/ReviewActions';
import { VideoTakes } from '../../Wall/components/VideoTakes';

const ROW = 'flex items-center gap-1.5 flex-wrap';

/**
 * Suggested next steps above the composer, the same ones the Wall tile offers: once the agent's
 * work waits for review, Review diff, Open PR and Push (View PR is in the header); for an artifact
 * agent, Open artifact and Commit. A video export session (ADR 0052) shows its takes instead, as its tile does,
 * also while it works on the next one; never review, PR or commit actions. Nothing otherwise.
 */
export function SuggestedActions({ agent }: { agent: AgentSummary }) {
  if (isVideoExport(agent)) {
    const v = agent.videoExport;
    return v && (v.takes.length > 0 || v.lastFailure) ? <VideoTakes agent={agent} className="border border-line" where="focus" /> : null;
  }
  const kind = tileBodyKind(agent);
  if (kind === 'review') {
    return (
      <div role="group" aria-label="Suggested actions" className={ROW}>
        <ReviewDiffLink agent={agent} />
        <PrActions agent={agent} showView={false} />
      </div>
    );
  }
  if (kind === 'artifact-review' && agent.artifactId) return <ArtifactActions agent={agent} />;
  return null;
}

function ArtifactActions({ agent }: { agent: AgentSummary }) {
  // Keeps the artifact's repo state fresh so Commit shows only while there is something to commit.
  useArtifactRepoState(agent.artifactId, agent.projectId);
  return (
    <div role="group" aria-label="Suggested actions" className={ROW}>
      <OpenArtifactLink artifactId={agent.artifactId!} />
      <CommitArtifactAction agent={agent} />
    </div>
  );
}
