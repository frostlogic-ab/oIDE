/**
 * The actions for an agent whose work waits for review: Review diff, Open PR (or View PR) and Push
 * to the PR. Shared by the Wall tile's footer and the suggestions above the Focus composer, so both
 * offer the same buttons under the same conditions.
 */
import { useState, type ReactNode, type Ref } from 'react';
import type { AgentSummary } from '@oide/protocol';
import { Button, LinkButton, type ButtonSize, type ButtonVariant } from '@oide/ui';
import { usePrAvailable } from '../../../stores/prAvailability';
import { navigate } from '../../../stores/router';
import { CommitArtifactButton, useKnownRepoState } from '../../../components/ArtifactCommit';
import { PrButton } from '../../../components/PrLink';
import { findWorktree, hasPendingForPr, useGit, useGitData } from '../../SourceControl/gitStore';
import { openPullRequest, pushToPullRequest } from '../actions';
import { shownPr, worksInProjectFolder } from '../logic';

/** "Review diff": the agent's changes in the Review screen (none for a video export session, ADR 0052). */
export function ReviewDiffLink({ agent, ref, variant = 'review', size }: { agent: AgentSummary; ref?: Ref<HTMLAnchorElement>; variant?: ButtonVariant; size?: ButtonSize }) {
  if (agent.purpose === 'video-export') return null;
  return (
    <LinkButton
      ref={ref}
      href={`#review/${agent.id}`}
      variant={variant}
      size={size}
      onClick={(e) => {
        e.preventDefault();
        navigate('review', { agentId: agent.id });
      }}
    >
      Review diff
    </LinkButton>
  );
}

/**
 * Open PR (no PR yet; not for project-folder work, which has no branch, nor for work the agent pushed to a PR
 * opened before it), View PR (with `showView`), and Push while an open PR lacks the worktree's newest work.
 */
export function PrActions({ agent, showView = true, size }: { agent: AgentSummary; showView?: boolean; size?: ButtonSize }) {
  const pr = shownPr(agent);
  // A video export session (ADR 0052) has no branch, commits or pull request: its work is takes in a folder.
  if (agent.purpose === 'video-export') return null;
  return (
    <>
      {/* Project-folder work is already in the checkout: no branch to open a pull request for (Review offers Commit and Push). */}
      {pr ? showView && <PrButton pr={pr} /> : !worksInProjectFolder(agent) && !agent.pushedTo && <OpenPrButton agent={agent} size={size} />}
      {agent.pr && (agent.pr.state === 'open' || agent.pr.state === 'draft') && <PushToPrButton agent={agent} number={agent.pr.number} size={size} />}
    </>
  );
}

/**
 * "Open artifact": the artifact itself, in the Artifacts Viewer. A video export tile (VideoTakes) passes the
 * design's title as `children`, a quieter `variant` and an `aria-label`.
 */
export function OpenArtifactLink({ artifactId, children = 'Open artifact', variant = 'review', className, 'aria-label': ariaLabel, title }: { artifactId: string; children?: ReactNode; variant?: ButtonVariant; className?: string; 'aria-label'?: string; title?: string }) {
  return (
    <LinkButton
      href={`#artifacts/${artifactId}`}
      variant={variant}
      className={className}
      aria-label={ariaLabel}
      title={title}
      onClick={(e) => {
        e.preventDefault();
        navigate('artifacts', { artifactId, open: true });
      }}
    >
      {children}
    </LinkButton>
  );
}

/**
 * Commit a repo artifact's uncommitted files (the repo state is kept fresh by whoever shows it). Never for a video
 * export session (ADR 0052): it reads its design and never writes it, so there is nothing of its to commit.
 */
export function CommitArtifactAction({ agent }: { agent: AgentSummary }) {
  const state = useKnownRepoState(agent.purpose === 'video-export' ? undefined : agent.artifactId);
  if (!agent.artifactId || agent.purpose === 'video-export') return null;
  return <CommitArtifactButton artifactId={agent.artifactId} agentId={agent.id} title={agent.title} state={state} />;
}

function OpenPrButton({ agent, size }: { agent: AgentSummary; size?: ButtonSize }) {
  const [busy, setBusy] = useState(false);
  const available = usePrAvailable(agent.projectId);
  if (!available) return null;
  return (
    <Button
      variant="review-outline"
      size={size}
      loading={busy}
      onClick={async () => {
        // Busy until the browser has the PR page: pushing, `gh pr create` and the hand-off take a while.
        setBusy(true);
        try {
          await openPullRequest(agent.id);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? 'Opening PR…' : 'Open PR'}
    </Button>
  );
}

/**
 * Follow-up work after the PR was opened goes up to that PR (main commits leftover files first).
 * Shown only while the worktree has something the PR lacks: new commits or uncommitted files.
 */
function PushToPrButton({ agent, number, size }: { agent: AgentSummary; number: number; size?: ButtonSize }) {
  const [busy, setBusy] = useState(false);
  useGitData([agent.projectId]);
  const pending = useGit((s) => hasPendingForPr(findWorktree(s.byProject, agent.id)));
  if (!pending && !busy) return null;
  return (
    <Button
      variant="review-outline"
      size={size}
      icon="arrow-up"
      disabled={busy}
      aria-label={`Push new changes to pull request #${number}`}
      title={`Push new changes to pull request #${number}`}
      onClick={async () => {
        setBusy(true);
        await pushToPullRequest(agent.id);
        await useGit.getState().load(agent.projectId);
        setBusy(false);
      }}
    >
      {busy ? 'Pushing…' : 'Push'}
    </Button>
  );
}
